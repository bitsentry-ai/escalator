import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { workspaceIdSchema } from "../src/contracts/index.js";
import {
  DurableWorkRunner,
  type RunnerOptions,
  type WorkFault,
  type WorkHandler,
} from "../src/application/jobs/runner.js";
import { WorkPoller } from "../src/application/jobs/poller.js";
import type {
  WorkLease,
  WorkQueue,
  WorkResult,
} from "../src/application/jobs/ports.js";

const scope = workspaceIdSchema.parse("org_fixture");
const options: RunnerOptions = {
  leaseMs: 5000,
  timeoutMs: 50,
  maxAttempts: 3,
  retryBaseMs: 1000,
  retryMaxMs: 60000,
  token: () => "claim-token",
  random: () => 0.5,
};
function lease(queue: WorkQueue, kind: string, attempt = 1): WorkLease {
  return {
    workspaceId: scope,
    queue,
    id: "work_1",
    kind,
    payload: {},
    token: "claim-token",
    attempt,
    dueAt: "2026-12-01T00:00:00.000Z",
    leaseExpiresAt: "2026-12-01T00:00:05.000Z",
  };
}
async function run(
  claimed: WorkLease,
  handler: WorkHandler,
  observe: (fault: WorkFault) => void,
  settles = true,
) {
  const events: string[] = [];
  const settled: WorkResult[] = [];
  const runner = new DurableWorkRunner(
    {
      claim: async () => claimed,
      settle: async (_lease, result) => {
        events.push("settle");
        settled.push(result);
        return settles;
      },
    },
    {
      job: new Map(claimed.queue === "job" ? [[claimed.kind, handler]] : []),
      outbox: new Map(
        claimed.queue === "outbox" ? [[claimed.kind, handler]] : [],
      ),
    },
    {
      ...options,
      observe: (fault) => {
        events.push(fault.fault);
        observe(fault);
      },
    },
  );
  const state = await runner.runOne(scope, claimed.queue);
  return { state, events, settled };
}
const fail = async () => {
  throw new Error("alice@example.com");
};

test("a thrown attempt is reported after settle with the caught error", async () => {
  const faults: WorkFault[] = [];
  const result = await run(lease("outbox", "paging.send"), fail, (fault) =>
    faults.push(fault),
  );
  assert.equal(result.state, "retry");
  assert.deepEqual(result.events, ["settle", "job.attempt_failed"]);
  assert.equal(
    faults[0].fault === "job.attempt_failed" && faults[0].cause,
    "threw",
  );
  assert.equal(
    faults[0].fault === "job.attempt_failed" &&
      (faults[0].error as Error).message,
    "alice@example.com",
  );
});

test("a deadline is reported as a timeout", async () => {
  const faults: WorkFault[] = [];
  await run(
    lease("job", "paging.step"),
    () => new Promise(() => {}),
    (fault) => faults.push(fault),
  );
  assert.deepEqual(
    faults.map((fault) => fault.fault === "job.attempt_failed" && fault.cause),
    ["timeout"],
  );
});

test("every terminal failure path reports job.failed, and re-armed chains say so", async () => {
  const cases: [WorkLease, WorkHandler, string][] = [
    [lease("outbox", "paging.send", 4), fail, "failed"],
    [lease("outbox", "paging.send", 3), fail, "failed"],
    [
      lease("job", "paging.receipt", 3),
      async () => ({ state: "retry", delayMs: 10 }),
      "failed",
    ],
    [lease("job", "paging.step"), async () => ({ state: "failed" }), "failed"],
    [lease("job", "probe.execute", 3), fail, "wait"],
    [lease("job", "probe.execute", 4), fail, "wait"],
    [lease("job", "paging.step", 3), fail, "wait"],
  ];
  for (const [claimed, handler, state] of cases) {
    const faults: WorkFault[] = [];
    const result = await run(claimed, handler, (fault) => faults.push(fault));
    assert.equal(result.state, state);
    const failed = faults.filter((fault) => fault.fault === "job.failed");
    assert.deepEqual(failed, [
      {
        fault: "job.failed",
        kind: claimed.kind,
        queue: claimed.queue,
        rearmed: state === "wait",
      },
    ]);
  }
});

test("waits, successes and stale settles report nothing", async () => {
  for (const [handler, settles] of [
    [async () => ({ state: "wait", delayMs: 10 }), true],
    [async () => ({ state: "completed", outcome: "accepted" }), true],
    [fail, false],
  ] as const) {
    const faults: WorkFault[] = [];
    await run(
      lease("outbox", "paging.send"),
      handler as WorkHandler,
      (fault) => faults.push(fault),
      settles,
    );
    assert.deepEqual(faults, []);
  }
});

test("an observer that throws does not change the settled result", async () => {
  for (const [claimed, handler] of [
    [lease("outbox", "paging.send"), fail],
    [lease("outbox", "paging.send", 3), fail],
    [lease("job", "probe.execute", 4), fail],
    [lease("job", "paging.step"), async () => ({ state: "completed" })],
  ] as const) {
    const quiet = await run(claimed, handler as WorkHandler, () => {});
    const loud = await run(claimed, handler as WorkHandler, () => {
      throw new Error("observer broke");
    });
    assert.equal(loud.state, quiet.state);
    assert.deepEqual(loud.settled, quiet.settled);
  }
});

test("a failed poll hands its error to the host", async () => {
  const errors: unknown[] = [];
  const failure = new Error("database unavailable");
  const poller = new WorkPoller(
    async () => {
      throw failure;
    },
    {
      intervalMs: 60_000,
      batchSize: 1,
      onError: (error) => errors.push(error),
    },
  );
  poller.start();
  await delay(10);
  await poller.stop();
  assert.deepEqual(errors, [failure]);
});
