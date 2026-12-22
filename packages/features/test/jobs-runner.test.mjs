import test from "node:test";
import { setImmediate } from "node:timers/promises";
import assert from "node:assert/strict";
import {
  DurableWorkRunner,
  retryDelay,
  validateWorkResult,
} from "../dist/esm/application/index.js";
const options = {
  leaseMs: 5000,
  timeoutMs: 100,
  maxAttempts: 3,
  retryBaseMs: 1000,
  retryMaxMs: 60000,
  token: () => "claim-token",
  random: () => 0.5,
};
const lease = {
  workspaceId: "org_fixture",
  queue: "outbox",
  id: "work_1",
  kind: "send",
  payload: {},
  token: "claim-token",
  attempt: 1,
  dueAt: "2026-09-19T00:00:00.000Z",
  leaseExpiresAt: "2026-09-19T00:00:05.000Z",
};
function fixture(handler, patch = {}, currentLease = lease) {
  const settled = [];
  const store = {
    claim: async ({ queue, kinds }) =>
      queue === currentLease.queue && kinds.includes(currentLease.kind)
        ? currentLease
        : undefined,
    settle: async (claimed, result) => {
      if (claimed.token !== currentLease.token) return false;
      settled.push(result);
      return true;
    },
  };
  return {
    settled,
    store,
    runner: new DurableWorkRunner(
      store,
      { job: new Map(), outbox: new Map([["send", handler]]) },
      { ...options, ...patch },
    ),
  };
}
test("a successful handler settles its claimed work with the provider receipt", async () => {
  const f = fixture(async ({ id }) => ({
    state: "completed",
    outcome: "accepted",
    receipt: `receipt-for-${id}`,
  }));
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "completed");
  assert.deepEqual(f.settled, [
    {
      state: "completed",
      outcome: "accepted",
      receipt: "receipt-for-work_1",
    },
  ]);
});
test("provider failure records uncertainty and bounded retry without persisting raw errors", async () => {
  const f = fixture(async () => {
    throw new Error("private-provider-error");
  });
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "retry");
  assert.deepEqual(f.settled[0], {
    state: "retry",
    delayMs: 750,
    outcome: "unknown",
  });
});
test("last allowed attempt fails without another retry", async () => {
  const f = fixture(
    async () => {
      throw new Error("failed");
    },
    {},
    { ...lease, attempt: 3 },
  );
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "failed");
  assert.deepEqual(f.settled[0], { state: "failed", outcome: "unknown" });
});
test("self-rescheduling jobs re-arm instead of failing after exhausted attempts", async () => {
  const handler = async () => {
    throw new Error("failed");
  };
  for (const attempt of [3, 4]) {
    const claimed = { ...lease, queue: "job", kind: "probe.execute", attempt };
    const settled = [];
    const runner = new DurableWorkRunner(
      {
        claim: async () => claimed,
        settle: async (_lease, result) => {
          settled.push(result);
          return true;
        },
      },
      { job: new Map([["probe.execute", handler]]), outbox: new Map() },
      options,
    );
    assert.equal(await runner.runOne("org_fixture", "job"), "wait");
    assert.deepEqual(settled, [{ state: "wait", delayMs: 60000 }]);
  }
});
test("timeout aborts the attempt and late handler completion does not settle twice", async () => {
  let finish;
  let signal;
  const f = fixture(
    (_lease, attemptSignal) => {
      signal = attemptSignal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    { timeoutMs: 5 },
  );
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "retry");
  assert.equal(signal.aborted, true);
  finish({ state: "completed", outcome: "accepted" });
  await setImmediate();
  assert.deepEqual(f.settled, [
    { state: "retry", delayMs: 750, outcome: "unknown" },
  ]);
});
test("stale settlement is reported and an empty queue is idle", async () => {
  const f = fixture(async () => ({ state: "completed", outcome: "accepted" }));
  f.store.settle = async () => false;
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "stale");
  f.store.claim = async () => undefined;
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "idle");
});
test("retry jitter stays bounded and invalid runner timing is rejected", () => {
  for (const attempt of [1, 2, 30, 100]) {
    const delay = retryDelay(attempt, options);
    assert.ok(delay > 0 && delay <= options.retryMaxMs);
  }
  assert.throws(
    () => fixture(async () => ({ state: "completed" }), { leaseMs: 100 }),
    /bounds/,
  );
});

test("a handler registered for the outbox cannot consume the job queue", async () => {
  const f = fixture(async () => ({ state: "completed", outcome: "accepted" }));
  assert.equal(await f.runner.runOne("org_fixture", "job"), "idle");
  assert.deepEqual(f.settled, []);
});

test("repeated process crashes exhaust the attempt budget before further I/O", async () => {
  let invoked = false;
  const f = fixture(
    async () => {
      invoked = true;
      return { state: "completed", outcome: "accepted" };
    },
    {},
    { ...lease, attempt: options.maxAttempts + 1 },
  );
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "failed");
  assert.equal(invoked, false);
  assert.deepEqual(f.settled[0], { state: "failed", outcome: "unknown" });
});

test("duplicate handler can decline settlement without revoking the active send", async () => {
  const f = fixture(async () => ({ state: "stale" }));
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "stale");
  assert.deepEqual(f.settled, []);
});
test("an explicit retry preserves its deadline and provider outcome", async () => {
  const f = fixture(async () => ({
    state: "retry",
    delayMs: 5000,
    outcome: "rejected",
  }));
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "retry");
  assert.deepEqual(f.settled[0], {
    state: "retry",
    delayMs: 5000,
    outcome: "rejected",
  });
});
test("an explicit retry cannot exceed the runner attempt budget", async () => {
  const f = fixture(
    async () => ({ state: "retry", delayMs: 5000, outcome: "rejected" }),
    {},
    { ...lease, attempt: 3 },
  );
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "failed");
  assert.deepEqual(f.settled[0], { state: "failed", outcome: "rejected" });
});

test("normal pending poll waits do not consume the failure budget", async () => {
  const settled = [];
  const runner = new DurableWorkRunner(
    {
      claim: async () => ({ ...lease, queue: "job", kind: "poll", attempt: 3 }),
      settle: async (_lease, result) => {
        settled.push(result);
        return true;
      },
    },
    {
      job: new Map([["poll", async () => ({ state: "wait", delayMs: 5000 })]]),
      outbox: new Map(),
    },
    options,
  );
  assert.equal(await runner.runOne("org_fixture", "job"), "wait");
  assert.deepEqual(settled, [{ state: "wait", delayMs: 5000 }]);
});

test("an outbox result without an outcome settles as unknown instead of redelivering the side effect", async () => {
  const f = fixture(async () => ({ state: "completed" }));
  f.store.settle = async (claimed, result) => {
    validateWorkResult(claimed, result);
    f.settled.push(result);
    return true;
  };
  assert.equal(await f.runner.runOne("org_fixture", "outbox"), "completed");
  assert.deepEqual(f.settled[0], { state: "completed", outcome: "unknown" });
});
