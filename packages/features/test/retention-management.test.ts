import test from "node:test";
import assert from "node:assert/strict";
import { RetentionManagement } from "../src/application/retention/management.js";
import type { RetentionPolicyManagement } from "../src/application/retention/policy-management.js";
import { MaintenanceAdmission } from "../src/application/retention/runtime.js";
import {
  workspaceIdSchema,
  responderIdSchema,
  defaultReplayRetention,
  type Actor,
} from "../src/contracts/index.js";
const actor: Actor = {
  workspaceId: workspaceIdSchema.parse("team"),
  responderId: responderIdSchema.parse("owner"),
  role: "administrator",
};
const input = { ...defaultReplayRetention, expectedVersion: null };
const query = {
  kind: "probe" as const,
  id: "probe",
  startAt: "2026-10-01T00:00:00.000Z",
  endAt: "2026-10-02T00:00:00.000Z",
  visibleAt: "2026-10-02T00:00:00.000Z",
};
function fixture() {
  const gate = new MaintenanceAdmission();
  let value: Awaited<ReturnType<RetentionPolicyManagement["get"]>> = {
    configured: null,
    effective: { ...defaultReplayRetention },
    limits: { ...defaultReplayRetention },
  };
  const management = new RetentionManagement(
    {
      get: async () => value,
      save: async (a) => {
        const saved = {
          ...value,
          configured: {
            ...defaultReplayRetention,
            workspaceId: a.workspaceId,
            version: 1,
            updatedAt: "2026-10-04T00:00:00.000Z",
          },
        };
        value = saved;
        return saved;
      },
    },
    {
      read: async () => {
        throw new Error("repository failure");
      },
    },
    gate,
  );
  return { gate, management };
}
test("settings remain usable while maintenance capacity gates coverage", async () => {
  const f = fixture();
  let release!: () => void;
  const held = f.gate.tryRun(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  assert.ok(await f.management.get(actor));
  assert.ok(await f.management.update(actor, input));
  await assert.rejects(f.management.report(actor, query), {
    code: "retention_busy",
  });
  release();
  await held;
});
test("authorization and strict input validation happen before maintenance admission", async () => {
  const f = fixture();
  let release!: () => void;
  const held = f.gate.tryRun(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  assert.throws(
    () => f.management.update({ ...actor, role: "viewer" }, input),
    { code: "forbidden" },
  );
  assert.throws(() =>
    f.management.update(actor, { ...input, workspaceId: "foreign" } as never),
  );
  assert.throws(() =>
    f.management.report(actor, { ...query, workspaceId: "foreign" } as never),
  );
  assert.equal((await f.management.get(actor)).configured, null);
  release();
  await held;
  await f.management.update(actor, input);
  assert.equal(
    (await f.management.get(actor)).configured?.workspaceId,
    actor.workspaceId,
  );
});
test("a failed coverage query releases capacity for subsequent settings reads", async () => {
  const f = fixture();
  await assert.rejects(f.management.report(actor, query), /repository failure/);
  await f.management.get(actor);
});
