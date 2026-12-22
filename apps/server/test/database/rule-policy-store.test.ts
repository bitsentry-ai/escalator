import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  ruleLiveRecordSchema,
  workspaceIdSchema,
} from "@bitsentry-escalator/features/contracts";
import { postgresRulePolicyStore } from "../../src/platform/database/postgres-rule-policy.store.js";
const scope = workspaceIdSchema.parse("org");
function record() {
  return ruleLiveRecordSchema.parse({
    version: {
      id: "rule",
      revision: 1,
      definition: {
        workspaceId: scope,
        serviceId: "api",
        environmentId: "prod",
        languageVersion: 1,
        selector: { kind: "probe", streamId: "probe", field: "failure" },
        aggregation: "sum",
        windowSeconds: 60,
        stepSeconds: 60,
        minimumSamples: 1,
        trigger: { operator: "gte", value: 1 },
        recovery: { operator: "lt", value: 1 },
        persistenceSeconds: 0,
        recoverySeconds: 0,
        cooldownSeconds: 0,
        severity: "high",
      },
    },
    generation: 1,
    revision: 1,
    mode: "shadow",
    title: "Probe",
    measurementHash: "a".repeat(64),
    state: null,
    incidentId: null,
    dueAt: "2026-10-07T00:01:00.000Z",
    jobId: "job",
  });
}
function fixture(replies: { id?: string; source_id?: string }[][] = []) {
  const db = {
    query: async () => ({ rows: replies.shift() ?? [] }),
  } as unknown as PoolClient;
  return postgresRulePolicyStore(db, scope);
}
test("a stream relinked while locking must be retried", async () => {
  const store = fixture([
    [{ source_id: "source" }],
    [{ id: "source" }],
    [{ source_id: "other" }],
  ]);
  await assert.rejects(store.lock(record()), /binding changed/);
});
test("missing policy facts do not fabricate a known historical policy", async () => {
  const store = fixture(),
    row = record();
  assert.deepEqual(await store.at(row, row.dueAt), {
    known: false,
    enabled: false,
    maintenance: false,
  });
});
test("wrong-tenant policy requests are refused", async () => {
  const store = fixture(),
    row = record();
  row.version.definition.workspaceId = workspaceIdSchema.parse("other");
  await assert.rejects(store.lock(row), { code: "scope_violation" });
  await assert.rejects(store.at(row, row.dueAt), { code: "scope_violation" });
});
