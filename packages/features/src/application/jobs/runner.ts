import type { WorkspaceId } from "../../contracts/index.js";
import type {
  DurableWorkStore,
  WorkLease,
  WorkQueue,
  WorkResult,
} from "./ports.js";

export type WorkHandlerResult = WorkResult | { state: "stale" };
export type WorkHandler = (
  lease: WorkLease,
  signal: AbortSignal,
) => Promise<WorkHandlerResult>;
/** What went wrong with a settled attempt; the raw kind is folded by the observer. */
export type WorkFault =
  | {
      fault: "job.attempt_failed";
      kind: string;
      queue: WorkQueue;
      cause: "threw" | "timeout";
      error: unknown;
    }
  | { fault: "job.failed"; kind: string; queue: WorkQueue; rearmed: boolean };
export interface RunnerOptions {
  leaseMs: number;
  timeoutMs: number;
  maxAttempts: number;
  retryBaseMs: number;
  retryMaxMs: number;
  token(): string;
  random(): number;
  /** Called only after a successful settle; it cannot change the result. */
  observe?(fault: WorkFault): void;
}
/** Bounded jitter applies only to this attempt, never another escalation deadline. */
export function retryDelay(
  attempt: number,
  options: Pick<RunnerOptions, "retryBaseMs" | "retryMaxMs" | "random">,
): number {
  const ceiling = Math.min(
    options.retryMaxMs,
    options.retryBaseMs * 2 ** Math.min(30, Math.max(0, attempt - 1)),
  );
  const sample = options.random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1)
    throw new Error("Invalid jitter source");
  return Math.max(1, Math.floor(ceiling / 2 + (sample * ceiling) / 2));
}
/** Nothing else would redo this work: each link of a chain enqueues its successor only when
 * it commits, and only its own job checks a heartbeat deadline or pages an escalation step.
 * Terminal failure re-arms the same job (fencing identity unchanged) after the maximum
 * backoff with a fresh attempt budget instead of silently ending it. */
const rearmedJobKinds: ReadonlySet<string> = new Set([
  "probe.execute",
  "heartbeat.deadline",
  "metrics.poll",
  "rules.evaluate",
  "paging.step",
]);
export class DurableWorkRunner {
  private readonly rearms = new WeakSet<WorkResult>();
  constructor(
    private readonly store: DurableWorkStore,
    private readonly handlers: Readonly<
      Record<WorkQueue, ReadonlyMap<string, WorkHandler>>
    >,
    private readonly options: RunnerOptions,
  ) {
    const { leaseMs, timeoutMs, maxAttempts, retryBaseMs, retryMaxMs } =
      options;
    if (
      ![leaseMs, timeoutMs, maxAttempts, retryBaseMs, retryMaxMs].every(
        Number.isSafeInteger,
      ) ||
      timeoutMs < 1 ||
      leaseMs < timeoutMs + 1000 ||
      leaseMs > 300_000 ||
      maxAttempts < 1 ||
      maxAttempts > 100 ||
      retryBaseMs < 1 ||
      retryMaxMs < retryBaseMs ||
      retryMaxMs > 3_600_000
    ) {
      throw new Error("Invalid durable runner bounds");
    }
  }
  async runOne(
    workspaceId: WorkspaceId,
    queue: WorkQueue,
  ): Promise<"idle" | "completed" | "retry" | "wait" | "failed" | "stale"> {
    const handlers = this.handlers[queue];
    if (!handlers.size) return "idle";
    const lease = await this.store.claim({
      workspaceId,
      queue,
      token: this.options.token(),
      leaseMs: this.options.leaseMs,
      kinds: [...handlers.keys()],
    });
    if (!lease) return "idle";
    if (lease.attempt > this.options.maxAttempts) {
      const exhausted = this.exhausted(lease, "unknown");
      if (!(await this.store.settle(lease, exhausted))) return "stale";
      this.settled(lease, exhausted);
      return exhausted.state;
    }
    // The adapter has committed before any handler (including network I/O) starts.
    const handler = handlers.get(lease.kind);
    if (!handler) throw new Error("Claim returned an unregistered work kind");
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let result: WorkHandlerResult;
    let cause: "threw" | "timeout" = "threw";
    let failure: { cause: typeof cause; error: unknown } | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          cause = "timeout";
          abort.abort();
          reject(new Error("Work attempt timed out"));
        }, this.options.timeoutMs);
      });
      result = await Promise.race([handler(lease, abort.signal), deadline]);
    } catch (error) {
      failure = { cause, error };
      // A failed/aborted external call may already have reached its provider.
      result =
        lease.attempt >= this.options.maxAttempts
          ? this.exhausted(lease, "unknown")
          : {
              state: "retry",
              delayMs: retryDelay(lease.attempt, this.options),
              outcome: "unknown",
            };
    } finally {
      clearTimeout(timer);
    }
    if (result.state === "stale") return "stale";
    if (result.state === "retry" && lease.attempt >= this.options.maxAttempts)
      result = this.exhausted(lease, result.outcome);
    // The side effect may have happened; never let a missing outcome force redelivery.
    if (
      queue === "outbox" &&
      result.state !== "wait" &&
      result.outcome === undefined
    )
      result = { ...result, outcome: "unknown" };
    if (!(await this.store.settle(lease, result))) return "stale";
    this.settled(lease, result, failure);
    return result.state;
  }
  private settled(
    lease: WorkLease,
    result: WorkResult,
    failure?: { cause: "threw" | "timeout"; error: unknown },
  ) {
    const { kind, queue } = lease;
    if (failure)
      this.notify({ fault: "job.attempt_failed", kind, queue, ...failure });
    const rearmed = this.rearms.has(result);
    if (result.state === "failed" || rearmed)
      this.notify({ fault: "job.failed", kind, queue, rearmed });
  }
  private notify(fault: WorkFault): void {
    try {
      this.options.observe?.(fault);
    } catch {
      /* Observability must not change a settled result. */
    }
  }
  private exhausted(
    lease: WorkLease,
    outcome: "unknown" | "rejected" | undefined,
  ): WorkResult {
    if (lease.queue !== "job" || !rearmedJobKinds.has(lease.kind))
      return { state: "failed", outcome };
    const rearm: WorkResult = {
      state: "wait",
      delayMs: this.options.retryMaxMs,
    };
    this.rearms.add(rearm);
    return rearm;
  }
}
