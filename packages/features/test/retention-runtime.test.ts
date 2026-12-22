import test from "node:test";
import assert from "node:assert/strict";
import { workspaceIdSchema } from "../src/contracts/index.js";
import {
  MaintenanceAdmission,
  withRetentionHandlers,
} from "../src/application/retention/runtime.js";
import { retentionMaintenanceKind } from "../src/application/retention/maintenance.js";
import type { WorkLease } from "../src/application/jobs/ports.js";
import type { WorkHandlers } from "../src/application/jobs/scheduler.js";
function hold(gate: MaintenanceAdmission) {
  let release!: () => void;
  const pending = gate.tryRun(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  return { pending, release };
}
test("maintenance admission does not queue and releases its slot after success and failure", async () => {
  const gate = new MaintenanceAdmission(),
    first = hold(gate);
  let ran = false;
  assert.deepEqual(
    await gate.tryRun(async () => {
      ran = true;
    }),
    { accepted: false },
  );
  assert.equal(ran, false);
  first.release();
  await first.pending;
  await assert.rejects(
    gate.tryRun(async () => {
      throw new Error("failed operation");
    }),
  );
  assert.deepEqual(await gate.tryRun(async () => 7), {
    accepted: true,
    value: 7,
  });
});
test("busy maintenance handlers wait and aborted work is stale", async () => {
  const gate = new MaintenanceAdmission(),
    held = hold(gate);
  const jobs = {
    run: async () => ({ state: "completed" as const }),
  };
  const base: WorkHandlers = { job: new Map(), outbox: new Map() };
  const handlers = withRetentionHandlers(base, jobs, gate);
  const lease: WorkLease = {
    workspaceId: workspaceIdSchema.parse("maintenance"),
    queue: "job",
    id: "job",
    kind: retentionMaintenanceKind,
    payload: {},
    token: "claim",
    attempt: 1,
    dueAt: "2026-10-04T00:00:00.000Z",
    leaseExpiresAt: "2026-10-04T00:00:30.000Z",
  };
  const run = handlers.job.get(retentionMaintenanceKind)!;
  assert.deepEqual(await run(lease, new AbortController().signal), {
    state: "wait",
    delayMs: 5000,
  });
  held.release();
  await held.pending;
  const abort = new AbortController();
  abort.abort();
  assert.deepEqual(await run(lease, abort.signal), { state: "stale" });
  assert.deepEqual(await run(lease, new AbortController().signal), {
    state: "completed",
  });
  assert.throws(() => withRetentionHandlers(handlers, jobs, gate));
});

test("shutdown drain waits for the operation after its caller stops waiting", async () => {
  const gate = new MaintenanceAdmission(),
    held = hold(gate);
  let drained = false;
  const drain = gate.drain().then(() => {
    drained = true;
  });
  await Promise.resolve();
  assert.equal(drained, false);
  held.release();
  await held.pending;
  await drain;
  assert.equal(drained, true);
});
