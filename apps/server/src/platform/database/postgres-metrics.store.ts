import type { PoolClient } from "pg";
import {
  metricMonitorSchema,
  metricScheduleSchema,
  metricObservationSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type { MetricsRecordStore } from "@bitsentry-escalator/features/application";
import {
  encodeJsonb,
  hasProviderSecret,
  listJsonbKeyset,
  lockAdvisory,
  pageOf,
  readJsonb,
} from "./pg-jsonb.js";

export function postgresMetricsStore(
  connection: PoolClient,
  scope: WorkspaceId,
): MetricsRecordStore {
  return {
    lockCapacity: () =>
      lockAdvisory(connection, ["escalator-metric-capacity", scope]),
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
                AND jsonb_typeof(data->'stepSeconds') = 'number'
                AND (data->>'stepSeconds')::numeric > 0
              THEN CEIL(10000::numeric / (data->>'stepSeconds')::numeric)
              ELSE 0
            END
          ), 0)::int AS units,
          BOOL_OR(
            jsonb_typeof(data->'enabled') IS DISTINCT FROM 'boolean'
            OR ((data->>'enabled')::boolean AND (
              jsonb_typeof(data->'stepSeconds') IS DISTINCT FROM 'number'
              OR (data->>'stepSeconds')::numeric <= 0
            ))
          ) AS invalid
        FROM escalator_metric_monitor WHERE workspace_id=$1 AND id<>$2`,
        [scope, excludeId],
      );
      const row = result.rows[0];
      if (row.invalid) throw new Error("Invalid metric capacity row");
      return { count: row.count, active: row.active, units: row.units };
    },
    get: (id, lock = false) =>
      readJsonb(
        connection,
        scope,
        "escalator_metric_monitor",
        "id",
        id,
        metricMonitorSchema.parse,
        lock,
      ),
    list: (page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_metric_monitor",
        page,
        metricMonitorSchema.parse,
      ),
    async put(value, expected) {
      const data = encodeJsonb(value);
      const result =
        expected === null
          ? await connection.query(
              "INSERT INTO escalator_metric_monitor(workspace_id,id,source_id,service_id,environment_id,auth_secret_id,version,data) VALUES($1,$2,$3,$4,$5,$6,$7::bigint,$8::jsonb) ON CONFLICT(workspace_id,id) DO NOTHING",
              [
                scope,
                value.id,
                value.sourceId,
                value.serviceId,
                value.environmentId,
                value.query.connection.authSecretId,
                value.version,
                data,
              ],
            )
          : await connection.query(
              "UPDATE escalator_metric_monitor SET version=$3::bigint,auth_secret_id=$4,data=$5::jsonb WHERE workspace_id=$1 AND id=$2 AND version=$6::bigint",
              [
                scope,
                value.id,
                value.version,
                value.query.connection.authSecretId,
                data,
                expected,
              ],
            );
      if (result.rowCount !== 1) return false;
      await connection.query(
        "INSERT INTO escalator_metric_version(workspace_id,monitor_id,version,data) VALUES($1,$2,$3::bigint,$4::jsonb)",
        [scope, value.id, value.version, data],
      );
      return true;
    },
    async version(id, version) {
      const result = await connection.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM escalator_metric_version WHERE workspace_id=$1 AND monitor_id=$2 AND version=$3::bigint",
        [scope, id, version],
      );
      return result.rows[0]
        ? metricMonitorSchema.parse({
            ...result.rows[0].data,
            workspaceId: scope,
          })
        : undefined;
    },
    hasSecret: (id) => hasProviderSecret(connection, scope, id),
    schedule: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_metric_schedule",
        "monitor_id",
        id,
        metricScheduleSchema.parse,
      ),
    async putSchedule(value) {
      await connection.query(
        "INSERT INTO escalator_metric_schedule(workspace_id,monitor_id,monitor_version,job_id,due_at,last_observation_id,data) VALUES($1,$2,$3::bigint,$4,$5::timestamptz,$6,$7::jsonb) ON CONFLICT(workspace_id,monitor_id) DO UPDATE SET monitor_version=EXCLUDED.monitor_version,job_id=EXCLUDED.job_id,due_at=EXCLUDED.due_at,last_observation_id=EXCLUDED.last_observation_id,data=EXCLUDED.data",
        [
          scope,
          value.monitorId,
          value.monitorVersion,
          value.jobId,
          value.dueAt,
          value.lastObservationId,
          encodeJsonb(value),
        ],
      );
    },
    observation: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_metric_observation",
        "id",
        id,
        metricObservationSchema.parse,
      ),
    async history(id, page) {
      const result = await connection.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM escalator_metric_observation WHERE workspace_id=$1 AND monitor_id=$2 AND ($3::text IS NULL OR (received_at,id)<(SELECT received_at,id FROM escalator_metric_observation WHERE workspace_id=$1 AND monitor_id=$2 AND id=$3)) ORDER BY received_at DESC,id DESC LIMIT $4",
        [scope, id, page.after ?? null, page.limit + 1],
      );
      return pageOf(
        result.rows.map((row) =>
          metricObservationSchema.parse({ ...row.data, workspaceId: scope }),
        ),
        page.limit,
      );
    },
    async window(query) {
      const result = await connection.query<{ data: Record<string, unknown> }>(
        "SELECT DISTINCT ON(observed_at) data FROM escalator_metric_observation WHERE workspace_id=$1 AND monitor_id=$2 AND monitor_version=$3::bigint AND observed_at BETWEEN $4::timestamptz AND $5::timestamptz AND received_at<=$6::timestamptz ORDER BY observed_at,received_at DESC,id DESC LIMIT $7",
        [
          scope,
          query.monitorId,
          query.monitorVersion,
          query.startAt,
          query.endAt,
          query.visibleAt,
          query.limit,
        ],
      );
      return result.rows.map((row) =>
        metricObservationSchema.parse({ ...row.data, workspaceId: scope }),
      );
    },
    async recordObservation(value) {
      await connection.query(
        "INSERT INTO escalator_metric_observation(workspace_id,id,monitor_id,monitor_version,observed_at,received_at,data) VALUES($1,$2,$3,$4::bigint,$5::timestamptz,$6::timestamptz,$7::jsonb)",
        [
          scope,
          value.id,
          value.monitorId,
          value.monitorVersion,
          value.observedAt,
          value.receivedAt,
          encodeJsonb(value),
        ],
      );
    },
  };
}
