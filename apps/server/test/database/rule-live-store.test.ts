import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { PoolClient } from "pg";
import {
  environmentSchema,
  serviceSchema,
  workspaceIdSchema,
  workspaceSchema,
  ruleLiveRecordSchema,
  ruleHistoryQuerySchema,
} from "@bitsentry-escalator/features/contracts";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { postgresRuleLiveStore } from "../../src/platform/database/postgres-rule-live.store.js";
import { postgresRulePolicyStore } from "../../src/platform/database/postgres-rule-policy.store.js";
import { postgresFixture, testDatabaseConfigured } from "./postgres-fixture.js";
const scope = workspaceIdSchema.parse("rules-org"),
  at = "2026-10-07T00:01:00.000Z";
function record() {
  return ruleLiveRecordSchema.parse({
    version: {
      id: "rule",
      revision: 1,
      definition: {
        languageVersion: 1,
        workspaceId: scope,
        serviceId: "api",
        environmentId: "prod",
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
    title: "Probe failures",
    measurementHash: "a".repeat(64),
    state: null,
    incidentId: null,
    dueAt: at,
    jobId: "job",
  });
}
function fixture(replies: { data: unknown }[][]) {
  const db = {
    query: async () => ({ rows: replies.shift() ?? [] }),
  } as unknown as PoolClient;
  return postgresRuleLiveStore(db, scope, {
    lock: async () => {},
    at: async () => ({ known: false, enabled: false, maintenance: false }),
  });
}
test("activation changing between lookup and row lock is retried instead of evaluated", async () => {
  const store = fixture([
    [{ data: record() }],
    [{ data: { ...record(), generation: 2 } }],
  ]);
  await assert.rejects(store.lock("rule"), /activation changed/);
});
test("missing retained stream fails rather than fabricating coverage", async () => {
  const store = fixture([]),
    query = ruleHistoryQuerySchema.parse({
      kind: "probe",
      streamId: "probe",
      serviceId: "api",
      environmentId: "prod",
      startAt: "2026-10-07T00:00:00.000Z",
      endAt: at,
      visibleAt: at,
    });
  await assert.rejects(store.history(query), { code: "not_found" });
});
test(
  "a late evaluation never overwrites newer, reactivated or retired rule state",
  {
    skip: testDatabaseConfigured()
      ? false
      : "No disposable PostgreSQL test database configured",
  },
  async () => {
    const database = await postgresFixture(
      (await readMigrations(resolve("migrations"))).filter(
        (item) => item.name < "0031_rule_catalog.sql",
      ),
    );
    const save = (row: ReturnType<typeof record>, expected: number) =>
      database.repository.withConnection(scope, (_tx, db) =>
        postgresRuleLiveStore(
          db,
          scope,
          postgresRulePolicyStore(db, scope),
        ).save(row, expected),
      );
    try {
      const { version, ...first } = record();
      const { workspaceId: _, ...definition } = version.definition;
      const dates = { createdAt: at, updatedAt: at };
      await database.repository.withConnection(scope, async (tx, db) => {
        await tx.workspace.insert(
          workspaceSchema.parse({ id: scope, name: "Rules", ...dates }),
        );
        await tx.services.insert(
          serviceSchema.parse({
            id: "api",
            workspaceId: scope,
            name: "API",
            key: "api",
            owningTeam: "Platform",
            enabled: true,
            ...dates,
          }),
        );
        await tx.environments.insert(
          environmentSchema.parse({
            id: "prod",
            workspaceId: scope,
            name: "Production",
            key: "production",
            isProduction: true,
            ...dates,
          }),
        );
        await db.query(
          "INSERT INTO escalator_rule_version(workspace_id,rule_id,revision,service_id,environment_id,definition) VALUES($1,'rule',1,'api','prod',$2::jsonb)",
          [scope, JSON.stringify(definition)],
        );
        await db.query(
          "INSERT INTO escalator_rule_runtime(workspace_id,rule_id,rule_revision,generation,revision,service_id,environment_id,due_at,data) VALUES($1,'rule',1,1,1,'api','prod',$2::timestamptz,$3::jsonb)",
          [scope, at, JSON.stringify(first)],
        );
      });

      assert.equal(await save({ ...record(), revision: 2 }, 1), true);
      assert.equal(await save({ ...record(), revision: 2 }, 1), false);
      assert.equal(
        await save({ ...record(), generation: 2, revision: 3 }, 2),
        false,
      );
      await database.repository.withConnection(scope, (_tx, db) =>
        db.query(
          "UPDATE escalator_rule_runtime SET retired_at=now(),revision=3,data=jsonb_set(data,'{revision}','3') WHERE workspace_id=$1 AND rule_id='rule'",
          [scope],
        ),
      );
      assert.equal(await save({ ...record(), revision: 4 }, 3), false);
    } finally {
      await database.dispose();
    }
  },
);
