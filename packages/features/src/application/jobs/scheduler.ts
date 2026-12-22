import { SchedulerProgress } from "../health/progress.js";
import type { WorkspaceId } from "../../contracts/index.js";
import type { DurableWorkStore, WorkDue, WorkQueue } from "./ports.js";
import {
  DurableWorkRunner,
  type RunnerOptions,
  type WorkHandler,
} from "./runner.js";
import { WorkDrain, WorkPoller, type PollerOptions } from "./poller.js";
import { expectDefined } from "../../contracts/expect-defined.js";
export type WorkHandlers = Readonly<
  Record<WorkQueue, ReadonlyMap<string, WorkHandler>>
>;
export function registerJobHandler(
  handlers: WorkHandlers,
  kind: string,
  duplicateMessage: string,
  handler: WorkHandler,
): WorkHandlers {
  if (handlers.job.has(kind)) throw new Error(duplicateMessage);
  return {
    job: new Map<string, WorkHandler>([...handlers.job, [kind, handler]]),
    outbox: handlers.outbox,
  };
}
/** Parallel sends, so a few receivers that never answer do not hold back the other pages. */
const outboxWorkers = 8;
/** Host owns identity, database and lifetime; both queues use the same durable protocol. */
export class DurableWorkScheduler {
  private readonly loops: WorkPoller[];
  private drains: WorkDrain[] = [];
  private running = false;
  private readonly health: SchedulerProgress;
  private stopping: Promise<void> | undefined;
  constructor(
    store: DurableWorkStore,
    workspaceId: WorkspaceId,
    handlers: WorkHandlers,
    runnerOptions: RunnerOptions,
    pollerOptions: Omit<PollerOptions, "onError"> & {
      onError(queue: WorkQueue, error: unknown): void;
      /** Each registered job kind occurs once; independent loops reserve deadline capacity. */
      jobLanes?: readonly (readonly string[])[];
      /** Bounded parallel workers for a dedicated single-kind lane; other lanes retain their slots. */
      jobConcurrency?: Readonly<Record<string, number>>;
    },
  ) {
    const lanes = pollerOptions.jobLanes ?? [[...handlers.job.keys()]];
    const kinds = lanes.flat();
    if (
      lanes.length < 1 ||
      lanes.length > 16 ||
      (pollerOptions.jobLanes && lanes.some((lane) => lane.length === 0)) ||
      new Set(kinds).size !== kinds.length ||
      kinds.length !== handlers.job.size ||
      kinds.some((kind) => !handlers.job.has(kind))
    )
      throw new Error("Job lanes must partition registered handlers");
    const parallel = new Map(
      Object.entries(pollerOptions.jobConcurrency ?? {}),
    );
    for (const [kind, count] of parallel) {
      if (
        !handlers.job.has(kind) ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > 32
      )
        throw new Error("Invalid job concurrency");
      if (!lanes.some((lane) => lane.length === 1 && lane[0] === kind))
        throw new Error("Parallel jobs require a dedicated lane");
    }
    const counts = lanes.map((lane) =>
      lane.length === 1 ? (parallel.get(lane[0]) ?? 1) : 1,
    );
    const workers = counts.reduce((sum, count) => sum + count, 0);
    // Per-kind settings are validated alone; name the combined budget they broke.
    if (workers > 64)
      throw new Error(
        `Job concurrency exceeds the scheduler limit: ${[...parallel].map(([kind, count]) => `${kind} ${count}`).join(" + ")} + ${workers - [...parallel.values()].reduce((sum, count) => sum + count, 0)} other job lanes need ${workers} workers, above 64; lower the probe or metric concurrency setting`,
      );
    const groups: {
      queue: WorkQueue;
      lane: number;
      handlers: WorkHandlers;
    }[] = [
      ...lanes.flatMap((lane, index) =>
        Array.from({ length: counts[index] }, () => ({
          queue: "job" as const,
          lane: index,
          handlers: {
            // Lanes were checked above to partition the registered handlers.
            job: new Map(
              lane.map((kind) => [
                kind,
                expectDefined(handlers.job.get(kind), `${kind} job handler`),
              ]),
            ),
            outbox: new Map<string, WorkHandler>(),
          },
        })),
      ),
      ...Array.from({ length: outboxWorkers }, () => ({
        queue: "outbox" as const,
        lane: lanes.length,
        handlers: { job: new Map(), outbox: handlers.outbox },
      })),
    ];
    this.health = new SchedulerProgress(groups.length);
    const workerSlots = groups.map((group, index) => {
      const runner = new DurableWorkRunner(
        store,
        group.handlers,
        runnerOptions,
      );
      const monitored = group.handlers[group.queue].size > 0;
      const runOne = async () => {
        const result = await runner.runOne(workspaceId, group.queue);
        if (monitored) this.health.record(index, result);
        return result;
      };
      const onError = (error: unknown) =>
        pollerOptions.onError(group.queue, error);
      return { ...group, index, monitored, runOne, onError };
    });
    if (!store.due) {
      this.loops = workerSlots.map(
        (worker) =>
          new WorkPoller(worker.runOne, {
            ...pollerOptions,
            onError: worker.onError,
          }),
      );
      return;
    }
    const due = store.due.bind(store);
    const drains = workerSlots.map(
      (worker) =>
        new WorkDrain(worker.runOne, pollerOptions.batchSize, worker.onError),
    );
    this.drains = drains;
    const queueKinds = {
      job: [...handlers.job.keys()],
      outbox: [...handlers.outbox.keys()],
    };
    const queues = (["job", "outbox"] as const).filter(
      (queue) => queueKinds[queue].length > 0,
    );
    const laneOf = new Map(
      lanes.flatMap((lane, index) => lane.map((kind) => [kind, index])),
    );
    const limit = Math.max(outboxWorkers, ...counts);
    // One read-only peek per queue and interval replaces a claim transaction per idle
    // worker; each queue peeks alone so a slow job scan cannot delay outbox delivery.
    this.loops = queues.map((queue) => {
      const queued = workerSlots.filter((worker) => worker.queue === queue);
      return new WorkPoller(
        async () => {
          let found: readonly WorkDue[];
          try {
            found = await due({
              workspaceId,
              queue,
              kinds: queueKinds[queue],
              limit,
            });
          } catch (error) {
            // Without the hint every free worker claims as it did before peeking.
            if (this.running)
              for (const worker of queued) drains[worker.index].wake();
            throw error;
          }
          if (!this.running) return "idle";
          const wanted = new Map<number, number>();
          for (const entry of found) {
            const lane =
              queue === "outbox" ? lanes.length : laneOf.get(entry.kind);
            if (lane !== undefined)
              wanted.set(lane, (wanted.get(lane) ?? 0) + entry.count);
          }
          this.dispatch(queued, wanted);
          return "idle";
        },
        {
          ...pollerOptions,
          onError: (error) => pollerOptions.onError(queue, error),
        },
      );
    });
  }
  /** Wake free workers up to each lane's due count; the rest record a successful idle peek. */
  private dispatch(
    workers: readonly { index: number; lane: number; monitored: boolean }[],
    wanted: Map<number, number>,
  ): void {
    for (const worker of workers) {
      const drain = this.drains[worker.index];
      if (drain.busy) continue;
      const count = wanted.get(worker.lane) ?? 0;
      if (count > 0) {
        wanted.set(worker.lane, count - 1);
        drain.wake();
      } else if (worker.monitored) this.health.record(worker.index, "idle");
    }
  }
  start(): void {
    if (this.stopping) throw new Error("Work scheduler is stopping");
    if (!this.health.snapshot().running) this.health.start();
    this.running = true;
    for (const drain of this.drains) drain.start();
    for (const loop of this.loops) loop.start();
  }
  progress(): ReturnType<SchedulerProgress["snapshot"]> {
    return this.health.snapshot();
  }
  stop(): Promise<void> {
    this.health.stop();
    this.running = false;
    if (!this.stopping)
      this.stopping = Promise.all([
        ...this.loops.map((loop) => loop.stop()),
        ...this.drains.map((drain) => drain.stop()),
      ])
        .then(() => undefined)
        .finally(() => {
          this.stopping = undefined;
        });
    return this.stopping;
  }
}
