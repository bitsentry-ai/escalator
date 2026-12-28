import test from "node:test";
import assert from "node:assert/strict";
import {
  metricsConformance,
  seedMetricFixture,
  metricFixtureObservation,
} from "@escalator-test/metrics";
import { workspaceIdSchema } from "@bitsentry-escalator/features/contracts";
import {
  metricPointAt,
  metricJobId,
} from "@bitsentry-escalator/features/application";
import { PostgresMetricsRepository } from "../../src/platform/database/repositories.js";
import {
  migratedFixture,
  postgresTestOptions,
  scopedQuery,
} from "./postgres-fixture.js";
metricsConformance(
  "standalone PostgreSQL metrics",
  async () => {
    const fixture = await migratedFixture();
    return {
      repository: new PostgresMetricsRepository(fixture.app),
      dispose: () => fixture.dispose(),
    };
  },
  postgresTestOptions,
);
test(
  "populated metric tables isolate tenants and version/observation receipts reject updates",
  postgresTestOptions,
  async () => {
    const fixture = await migratedFixture();
    try {
      const repository = new PostgresMetricsRepository(fixture.app),
        scope = workspaceIdSchema.parse("metrics_rls");
      await repository.transaction(scope, async (tx) => {
        const monitor = await seedMetricFixture(tx);
        const receipt = await tx.metrics.observe(
          metricFixtureObservation(
            tx,
            monitor,
            "receipt",
            metricPointAt(tx.now, 60),
          ),
        );
        await tx.metrics.putSchedule({
          workspaceId: scope,
          monitorId: monitor.id,
          monitorVersion: 1,
          jobId: metricJobId(scope, monitor.id, 1, tx.now),
          dueAt: tx.now,
          lastObservationId: receipt.id,
          active: false,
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
          for (const kind of [
            "monitor",
            "version",
            "observation",
            "schedule",
          ]) {
            const rows = await connection.query(
              `SELECT data FROM escalator_metric_${kind}`,
            );
            assert.equal(rows.rowCount, workspace === scope ? 1 : 0);
          }
          await connection.query("COMMIT");
        }
        for (const kind of ["version", "observation"]) {
          await connection.query("BEGIN");
          await connection.query(
            "SELECT set_config('app.workspace_id',$1,true)",
            [scope],
          );
          await assert.rejects(
            connection.query(`UPDATE escalator_metric_${kind} SET data=data`),
            { code: "42501" },
          );
          await connection.query("ROLLBACK");
        }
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
  "each metric version row keeps the configuration it was saved with",
  postgresTestOptions,
  async () => {
    const fixture = await migratedFixture();
    try {
      const repository = new PostgresMetricsRepository(fixture.app),
        scope = workspaceIdSchema.parse("metric_versions");
      const original = await repository.transaction(scope, seedMetricFixture);
      const errorsQuery = "sum(increase(new_errors_total[60s]))";
      await repository.transaction(scope, async (tx) => {
        assert.ok(await tx.metrics.lock(original.id));
        assert.equal(
          await tx.metrics.put(
            {
              ...original,
              name: "Changed",
              query: { ...original.query, errorsQuery },
              version: 2,
              updatedAt: tx.now,
            },
            1,
          ),
          true,
        );
      });
      assert.deepEqual(
        await scopedQuery(fixture.app)(
          scope,
          "SELECT version::int AS version,data->>'name' AS name,data->'query'->>'errorsQuery' AS errors FROM escalator_metric_version WHERE __scope__=$1 AND monitor_id=$2 ORDER BY version",
          [scope, original.id],
        ),
        [
          {
            version: 1,
            name: original.name,
            errors: original.query.errorsQuery,
          },
          { version: 2, name: "Changed", errors: errorsQuery },
        ],
      );
    } finally {
      await fixture.dispose();
    }
  },
);

test(
  "metric capacitySummary computes exact numeric units, excludes candidate, and fails on corrupt rows",
  postgresTestOptions,
  async () => {
    const fixture = await migratedFixture();
    try {
      const repository = new PostgresMetricsRepository(fixture.app);
      const scope = workspaceIdSchema.parse("metric_cap");
      await repository.transaction(scope, async (tx) => {
        const monitor = await seedMetricFixture(tx);
        const included = await tx.metrics.capacitySummary("other");
        assert.deepEqual(included, {
          count: 1,
          active: 1,
          units: Math.ceil(10000 / monitor.stepSeconds),
        });
        const excluded = await tx.metrics.capacitySummary(monitor.id);
        assert.deepEqual(excluded, { count: 0, active: 0, units: 0 });
      });
      const conn = await fixture.app.connect();
      try {
        await conn.query("BEGIN");
        await conn.query("SELECT set_config('app.workspace_id',$1,true)", [
          scope,
        ]);
        await conn.query(
          "UPDATE escalator_metric_monitor SET version = version + 1, data = jsonb_set(jsonb_set(data, '{version}', to_jsonb(version + 1)), '{stepSeconds}', '0'::jsonb) WHERE workspace_id=$1",
          [scope],
        );
        await conn.query("COMMIT");
      } finally {
        conn.release();
      }
      await assert.rejects(
        repository.transaction(scope, (tx) =>
          tx.metrics.capacitySummary("other"),
        ),
        /Invalid metric capacity row/,
      );
    } finally {
      await fixture.dispose();
    }
  },
);
