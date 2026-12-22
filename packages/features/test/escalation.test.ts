import test from "node:test";
import { z } from "zod";
import assert from "node:assert/strict";
import {
  defaultEscalationPolicy,
  snapshotPolicy,
  escalationSteps,
} from "../src/domain/escalation/ladder.js";
import {
  escalationPolicySchema,
  type PolicySnapshot,
} from "../src/contracts/index.js";
const createdAt = "2026-09-19T00:00:00.000Z";
function policy(): PolicySnapshot {
  return defaultEscalationPolicy(
    z
      .strictObject(escalationPolicySchema.shape)
      .omit({ steps: true })
      .parse({
        id: "policy",
        workspaceId: "workspace",
        serviceId: "api",
        version: 1,
        primaryScheduleId: "primary",
        peerScheduleId: "peer",
        fallbackResponderIds: ["fallback"],
        terminal: {
          reminderIntervalMs: 900_000,
          maxReminders: 2,
          action: "notify_operator",
          notifyResponderIds: ["operator"],
        },
      }),
  );
}
const at = (minute: number) =>
  new Date(Date.parse(createdAt) + minute * 60_000).toISOString();
test("default immutable policy uses primary 0/2/7, peer 12, fallback 17", () => {
  const snapshot = policy();
  assert.deepEqual(
    snapshot.steps.map((step) => [step.offsetMs / 60_000, step.target]),
    [
      [0, "primary"],
      [2, "primary"],
      [7, "primary"],
      [12, "peer"],
      [17, "fallback"],
    ],
  );
  const editable = escalationPolicySchema.parse(snapshot);
  const saved = snapshotPolicy(editable);
  editable.steps[0]!.offsetMs = 999;
  editable.fallbackResponderIds.length = 0;
  assert.equal(saved.steps[0]!.offsetMs, 0);
  assert.equal(saved.fallbackResponderIds.length, 1);
  assert.ok(Object.isFrozen(saved.steps[0]));
  assert.equal(saved.version, 1);
});
test("the ladder ends with bounded reminders and an explicit operator notification", () => {
  const steps = escalationSteps(policy(), createdAt);
  assert.deepEqual(
    steps.slice(5).map((step) => [step.id, step.dueAt, step.target]),
    [
      ["reminder:1", at(32), "fallback"],
      ["reminder:2", at(47), "fallback"],
      ["terminal", at(62), "operator"],
    ],
  );
});
test("malformed policy order and reserved IDs are rejected", () => {
  const editable = escalationPolicySchema.parse(policy());
  editable.steps[1]!.offsetMs = 0;
  assert.throws(() => snapshotPolicy(editable));
  const reserved = escalationPolicySchema.parse(policy());
  reserved.steps[0]!.id = "reminder:1";
  assert.throws(() => snapshotPolicy(reserved));
  assert.throws(() => snapshotPolicy({ ...policy(), terminal: undefined }));
});
