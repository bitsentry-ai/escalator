import test from "node:test";
import assert from "node:assert/strict";
import { probeConformance, seedProbeFixture } from "@escalator-test/probes";
import {
  workspaceIdSchema,
  probeResultSchema,
} from "@bitsentry-escalator/features/contracts";
import {
  observeProbe,
  probeJobId,
} from "@bitsentry-escalator/features/application";
import { PostgresProbeRepository } from "../../src/platform/database/repositories.js";
import { PostgresWorkStore } from "../../src/platform/jobs/postgres-work.store.js";
import { migratedFixture, postgresTestOptions } from "./postgres-fixture.js";
probeConformance(
  "standalone PostgreSQL probes",
  async () => {
    const fixture = await migratedFixture();
    return {
      repository: new PostgresProbeRepository(fixture.app),
      work: new PostgresWorkStore(fixture.app),
      dispose: () => fixture.dispose(),
    };
  },
  postgresTestOptions,
);
test(
  "populated probe tables enforce scope and observation receipts reject updates",
  postgresTestOptions,
  async () => {
    const fixture = await migratedFixture();
    try {
      const repository = new PostgresProbeRepository(fixture.app);
      const scope = workspaceIdSchema.parse("probe_rls");
      await repository.transaction(scope, async (tx) => {
        const probe = await seedProbeFixture(tx);
        const result = probeResultSchema.parse({
          id: "run",
          workspaceId: scope,
          probeId: probe.id,
          probeVersion: 1,
          observedAt: tx.now,
          outcome: "failed",
          reason: "timeout",
          statusCode: null,
          durationMs: 1000,
        });
        await tx.probes.recordResult(result);
        const decision = observeProbe(probe, undefined, result);
        assert.ok("state" in decision);
        await tx.probes.putState(decision.state);
        await tx.probes.putSchedule({
          probeId: probe.id,
          workspaceId: scope,
          probeVersion: 1,
          jobId: probeJobId(scope, probe.id, 1, tx.now),
          dueAt: tx.now,
        });
      });
      const connection = await fixture.app.connect();
      try {
        for (const workspace of ["", "foreign", scope]) {
          await connection.query("BEGIN");
          await connection.query(
            "SELECT set_config('app.workspace_id',$1,true)",
            [workspace],
          );
          for (const table of [
            "escalator_probe",
            "escalator_probe_result",
            "escalator_probe_state",
            "escalator_probe_schedule",
          ]) {
            const result = await connection.query(`SELECT data FROM ${table}`);
            assert.equal(result.rowCount, workspace === scope ? 1 : 0);
          }
          await connection.query("COMMIT");
        }
        await connection.query("BEGIN");
        await connection.query(
          "SELECT set_config('app.workspace_id',$1,true)",
          [scope],
        );
        await assert.rejects(
          connection.query("UPDATE escalator_probe_result SET data=data"),
          { code: "42501" },
        );
        await connection.query("ROLLBACK");
      } finally {
        await connection.query("ROLLBACK");
        connection.release();
      }
    } finally {
      await fixture.dispose();
    }
  },
);

test(
  "capacitySummary computes exact numeric units, excludes candidate, and fails on corrupt rows",
  postgresTestOptions,
  async () => {
    const fixture = await migratedFixture();
    try {
      const repository = new PostgresProbeRepository(fixture.app);
      const scope = workspaceIdSchema.parse("probe_cap");
      await repository.transaction(scope, async (tx) => {
        await seedProbeFixture(tx);
        const included = await tx.probes.capacitySummary("other");
        assert.deepEqual(included, {
          count: 1,
          active: 1,
          units: Math.ceil(1000 / 60),
        });
        const excluded = await tx.probes.capacitySummary("probe");
        assert.deepEqual(excluded, { count: 0, active: 0, units: 0 });
      });
      const conn = await fixture.app.connect();
      try {
        await conn.query("BEGIN");
        await conn.query("SELECT set_config('app.workspace_id',$1,true)", [
          scope,
        ]);
        await conn.query(
          "UPDATE escalator_probe SET version = version + 1, data = jsonb_set(jsonb_set(data, '{version}', to_jsonb(version + 1)), '{intervalSeconds}', '0'::jsonb) WHERE workspace_id=$1 AND id='probe'",
          [scope],
        );
        await conn.query("COMMIT");
      } finally {
        conn.release();
      }
      await assert.rejects(
        repository.transaction(scope, (tx) =>
          tx.probes.capacitySummary("other"),
        ),
        /Invalid probe capacity row/,
      );
    } finally {
      await fixture.dispose();
    }
  },
);
