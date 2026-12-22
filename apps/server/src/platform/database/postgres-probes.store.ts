import type { PoolClient } from "pg";
import {
  probeSchema,
  probeResultSchema,
  probeStateSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import {
  probeScheduleSchema,
  type ProbeRecordStore,
} from "@bitsentry-escalator/features/application";
import {
  encodeJsonb,
  hasProviderSecret,
  listJsonbKeyset,
  lockAdvisory,
  readJsonb,
} from "./pg-jsonb.js";

export function postgresProbeStore(
  connection: PoolClient,
  scope: WorkspaceId,
): ProbeRecordStore {
  return {
    lockCapacity: () =>
      lockAdvisory(connection, ["escalator-probe-capacity", scope]),
    async capacitySummary(excludeId) {
      const result = await connection.query<{
        count: number;
        active: number;
        units: number;
        invalid: boolean | null;
      }>(
        `SELECT
          COUNT(*)::int AS count,
          COUNT(*) FILTER (WHERE jsonb_typeof(data->'enabled') = 'boolean' AND (data->>'enabled')::boolean)::int AS active,
          COALESCE(SUM(
            CASE
              WHEN jsonb_typeof(data->'enabled') = 'boolean' AND (data->>'enabled')::boolean
                AND jsonb_typeof(data->'config'->'timeoutMs') = 'number'
                AND jsonb_typeof(data->'intervalSeconds') = 'number'
                AND (data->>'intervalSeconds')::numeric > 0
              THEN CEIL((data->'config'->>'timeoutMs')::numeric / (data->>'intervalSeconds')::numeric)
              ELSE 0
            END
          ), 0)::int AS units,
          BOOL_OR(
            jsonb_typeof(data->'enabled') IS DISTINCT FROM 'boolean'
            OR ((data->>'enabled')::boolean AND (
              jsonb_typeof(data->'config'->'timeoutMs') IS DISTINCT FROM 'number'
              OR jsonb_typeof(data->'intervalSeconds') IS DISTINCT FROM 'number'
              OR (data->>'intervalSeconds')::numeric <= 0
            ))
          ) AS invalid
        FROM escalator_probe WHERE workspace_id=$1 AND id<>$2`,
        [scope, excludeId],
      );
      const row = result.rows[0];
      if (row.invalid) throw new Error("Invalid probe capacity row");
      return { count: row.count, active: row.active, units: row.units };
    },
    get: (id, lock = false) =>
      readJsonb(
        connection,
        scope,
        "escalator_probe",
        "id",
        id,
        probeSchema.parse,
        lock,
      ),
    list: (page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_probe",
        page,
        probeSchema.parse,
      ),
    async put(value, expected) {
      const result =
        expected === null
          ? await connection.query(
              "INSERT INTO escalator_probe (workspace_id,id,source_id,service_id,environment_id,auth_secret_id,version,data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (workspace_id,id) DO NOTHING",
              [
                scope,
                value.id,
                value.sourceId,
                value.serviceId,
                value.environmentId,
                value.config.authSecretId,
                value.version,
                encodeJsonb(value),
              ],
            )
          : await connection.query(
              "UPDATE escalator_probe SET auth_secret_id=$3,version=$4,data=$5 WHERE workspace_id=$1 AND id=$2 AND version=$6",
              [
                scope,
                value.id,
                value.config.authSecretId,
                value.version,
                encodeJsonb(value),
                expected,
              ],
            );
      return result.rowCount === 1;
    },
    hasSecret: (id) => hasProviderSecret(connection, scope, id),
    schedule: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_probe_schedule",
        "probe_id",
        id,
        probeScheduleSchema.parse,
      ),
    async putSchedule(value) {
      await connection.query(
        "INSERT INTO escalator_probe_schedule (workspace_id,probe_id,job_id,due_at,data) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (workspace_id,probe_id) DO UPDATE SET job_id=EXCLUDED.job_id,due_at=EXCLUDED.due_at,data=EXCLUDED.data",
        [scope, value.probeId, value.jobId, value.dueAt, encodeJsonb(value)],
      );
    },
    state: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_probe_state",
        "probe_id",
        id,
        probeStateSchema.parse,
      ),
    async putState(value) {
      await connection.query(
        "INSERT INTO escalator_probe_state (workspace_id,probe_id,last_result_id,data) VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,probe_id) DO UPDATE SET last_result_id=EXCLUDED.last_result_id,data=EXCLUDED.data",
        [scope, value.probeId, value.lastResultId, encodeJsonb(value)],
      );
    },
    result: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_probe_result",
        "id",
        id,
        probeResultSchema.parse,
      ),
    results: (id, page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_probe_result",
        page,
        probeResultSchema.parse,
        { column: "probe_id", value: id },
      ),
    async recordResult(value) {
      await connection.query(
        "INSERT INTO escalator_probe_result (workspace_id,id,probe_id,observed_at,data) VALUES ($1,$2,$3,$4,$5)",
        [
          scope,
          value.id,
          value.probeId,
          value.observedAt,
          encodeJsonb(value),
        ],
      );
    },
  };
}
