import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  deliveryFailureSchema,
  pagingChannelSchema,
  signalSourceKindSchema,
  workKindOf,
  workKindSchema,
  workspaceIdSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type {
  DiagnosticsReader,
  DiagnosticsSections,
} from "@bitsentry-escalator/features/application";
import { acquire } from "../health/postgres-health.reader.js";

type Row = { outer?: string | null; key: string | null; count: number };
type Query = <T extends QueryResultRow = Record<string, unknown>>(
  sql: string,
) => Promise<T[]>;
const day = 86_400_000;
const enabled = "data->>'enabled'='true'";
const since = (days: number, field: string, alias = "") =>
  `(${alias}data->>'${field}')::timestamptz > transaction_timestamp() - interval '${days} days'`;

function fold<K extends string>(
  keys: readonly K[],
  rows: readonly Row[],
  fallback?: K,
): Record<K, number> {
  const counts = Object.fromEntries(keys.map((key) => [key, 0])) as Record<
    K,
    number
  >;
  for (const row of rows) {
    const key = keys.find((item) => item === row.key) ?? fallback;
    if (key !== undefined) counts[key] += row.count;
  }
  return counts;
}
function nested<O extends string, I extends string>(
  outer: readonly O[],
  inner: readonly I[],
  rows: readonly Row[],
  fallback?: I,
): Record<O, Record<I, number>> {
  return Object.fromEntries(
    outer.map((key) => [
      key,
      fold(
        inner,
        rows.filter((row) => row.outer === key),
        fallback,
      ),
    ]),
  ) as Record<O, Record<I, number>>;
}
function recency(now: Date, last: Date | null) {
  if (last === null) return "none";
  const age = now.getTime() - last.getTime();
  if (age < day) return "day";
  if (age < 7 * day) return "week";
  return age < 30 * day ? "month" : "older";
}

async function setup(query: Query) {
  const [row] = await query(`SELECT
    EXISTS(SELECT 1 FROM escalator_service WHERE workspace_id=$1 AND enabled) AS "service",
    EXISTS(SELECT 1 FROM escalator_environment WHERE workspace_id=$1) AS "environment",
    EXISTS(SELECT 1 FROM escalator_secret WHERE workspace_id=$1 AND channel IS NOT NULL AND disabled_at IS NULL) AS "channelCredential",
    EXISTS(SELECT 1 FROM escalator_contact WHERE workspace_id=$1 AND ${enabled}) AS "contact",
    EXISTS(SELECT 1 FROM escalator_schedule WHERE workspace_id=$1 AND ${enabled}) AS "schedule",
    EXISTS(SELECT 1 FROM escalator_policy WHERE workspace_id=$1 AND ${enabled}) AS "enabledPolicy",
    (EXISTS(SELECT 1 FROM escalator_signal_source WHERE workspace_id=$1 AND ${enabled})
      OR EXISTS(SELECT 1 FROM escalator_probe WHERE workspace_id=$1 AND ${enabled})
      OR EXISTS(SELECT 1 FROM escalator_heartbeat_probe WHERE workspace_id=$1 AND ${enabled})
      OR EXISTS(SELECT 1 FROM escalator_metric_monitor WHERE workspace_id=$1 AND ${enabled})) AS "signalSourceOrMonitor",
    EXISTS(SELECT 1 FROM escalator_incident WHERE workspace_id=$1) AS "firstIncident",
    EXISTS(SELECT 1 FROM escalator_delivery_attempt WHERE workspace_id=$1 AND data->>'outcome'='accepted') AS "firstPageAccepted",
    EXISTS(SELECT 1 FROM escalator_page WHERE workspace_id=$1 AND data->>'acknowledgedAt' IS NOT NULL) AS "firstAcknowledgement"`);
  return row;
}
async function configuration(query: Query) {
  const count = (table: string, filter = enabled) =>
    `(SELECT count(*)::integer FROM ${table} WHERE workspace_id=$1 AND ${filter})`;
  const [row] = await query(`SELECT
    ${count("escalator_service", "enabled")} AS "services",
    ${count("escalator_environment", "true")} AS "environments",
    ${count("escalator_schedule")} AS "schedules",
    ${count("escalator_policy")} AS "enabledPolicies",
    ${count("escalator_probe")} AS "probes",
    ${count("escalator_heartbeat_probe")} AS "heartbeats",
    ${count("escalator_metric_monitor")} AS "metricMonitors",
    ${count("escalator_deploy_target")} AS "deployTargets",
    EXISTS(SELECT 1 FROM escalator_investigation_settings WHERE workspace_id=$1 AND enabled) AS "investigationConfigured"`);
  const grouped = (table: string, key: string, filter = enabled) =>
    query<Row>(
      `SELECT ${key} AS key, count(*)::integer AS count FROM ${table} WHERE workspace_id=$1 AND ${filter} GROUP BY 1`,
    );
  return {
    ...row,
    responders: fold(
      ["administrator", "responder", "viewer"],
      await grouped("escalator_responder", "role", "enabled"),
    ),
    contactsByChannel: fold(
      pagingChannelSchema.options,
      await grouped("escalator_contact", "data->>'channel'"),
    ),
    signalSourcesByKind: fold(
      signalSourceKindSchema.options,
      await grouped("escalator_signal_source", "data->>'kind'"),
    ),
  };
}
async function activity(query: Query) {
  const window = (field: string, alias = "") => since(30, field, alias);
  const [scalars] = await query<{
    now: Date;
    incidents: number;
    last_incident: Date | null;
    last_ack: Date | null;
  }>(`SELECT transaction_timestamp() AS now,
    (SELECT count(*)::integer FROM escalator_incident WHERE workspace_id=$1 AND ${window("openedAt")}) AS incidents,
    (SELECT max((data->>'openedAt')::timestamptz) FROM escalator_incident WHERE workspace_id=$1) AS last_incident,
    (SELECT max((data->>'acknowledgedAt')::timestamptz) FROM escalator_page WHERE workspace_id=$1) AS last_ack`);
  const pages = await query<Row>(
    `SELECT data->>'state' AS key, count(*)::integer AS count FROM escalator_page WHERE workspace_id=$1 AND ${window("createdAt")} GROUP BY 1`,
  );
  const attempts =
    await query<Row>(`SELECT d.data->>'channel' AS "outer", a.data->>'outcome' AS key, count(*)::integer AS count
    FROM escalator_delivery_attempt a JOIN escalator_delivery d ON d.workspace_id=a.workspace_id AND d.id=a.delivery_id
    WHERE a.workspace_id=$1 AND ${window("startedAt", "a.")} GROUP BY 1,2`);
  const steps = await query<Row>(
    `SELECT data->>'disposition' AS key, count(*)::integer AS count FROM escalator_page_step WHERE workspace_id=$1 AND ${window("recordedAt")} GROUP BY 1`,
  );
  const [acknowledged] = await query(`SELECT
    count(*) FILTER (WHERE wait < interval '1 minute')::integer AS "under1m",
    count(*) FILTER (WHERE wait >= interval '1 minute' AND wait < interval '5 minutes')::integer AS "under5m",
    count(*) FILTER (WHERE wait >= interval '5 minutes' AND wait < interval '15 minutes')::integer AS "under15m",
    count(*) FILTER (WHERE wait >= interval '15 minutes' AND wait < interval '1 hour')::integer AS "under1h",
    count(*) FILTER (WHERE wait >= interval '1 hour')::integer AS "over1h"
    FROM (SELECT (data->>'acknowledgedAt')::timestamptz - (data->>'createdAt')::timestamptz AS wait
      FROM escalator_page WHERE workspace_id=$1 AND data->>'acknowledgedAt' IS NOT NULL AND ${window("createdAt")}) t`);
  const [depth] =
    await query(`SELECT count(*) FILTER (WHERE n=1)::integer AS "one",
    count(*) FILTER (WHERE n=2)::integer AS "two", count(*) FILTER (WHERE n>=3)::integer AS "threeOrMore"
    FROM (SELECT count(*) AS n FROM escalator_page_step s JOIN escalator_page p ON p.workspace_id=s.workspace_id AND p.id=s.page_id
      WHERE s.workspace_id=$1 AND s.data->>'disposition'='dispatch' AND ${window("createdAt", "p.")} GROUP BY s.page_id) t`);
  return {
    windowDays: 30,
    incidentsOpened: scalars.incidents,
    pagesByState: fold(
      ["open", "exhausted", "acknowledged", "resolved"],
      pages,
    ),
    attemptsByChannel: nested(
      pagingChannelSchema.options,
      ["in_flight", "accepted", "failed", "unknown"],
      attempts,
    ),
    stepsByDisposition: fold(["dispatch", "skipped", "uncovered"], steps),
    timeToAcknowledge: acknowledged,
    escalationDepth: depth,
    lastIncident: recency(scalars.now, scalars.last_incident),
    lastAcknowledgement: recency(scalars.now, scalars.last_ack),
  };
}
async function attention(query: Query) {
  const week = (field: string, alias = "") => since(7, field, alias);
  const deliveries = await query<Row>(`SELECT d.data->>'channel' AS "outer",
      CASE WHEN a.data->>'outcome'='failed' THEN a.data->>'failureReason' END AS key, count(*)::integer AS count
    FROM escalator_delivery d
    JOIN LATERAL (SELECT data FROM escalator_delivery_attempt
      WHERE workspace_id=d.workspace_id AND delivery_id=d.id ORDER BY attempt DESC LIMIT 1) a ON true
    WHERE d.workspace_id=$1 AND ${week("createdAt", "d.")} AND a.data->>'outcome' IN ('failed','unknown')
    GROUP BY 1,2`);
  const [scalars] = await query(`SELECT
    (SELECT count(*)::integer FROM escalator_page_step WHERE workspace_id=$1 AND data->>'disposition'='uncovered' AND ${week("recordedAt")}) AS uncovered,
    (SELECT count(*)::integer FROM escalator_page WHERE workspace_id=$1 AND data->>'state'='exhausted' AND ${week("createdAt")}) AS exhausted`);
  const failed = (
    await query<Row>(`SELECT kind AS key, count(*)::integer AS count FROM escalator_job
      WHERE workspace_id=$1 AND state='failed' AND completed_at > transaction_timestamp() - interval '7 days' GROUP BY 1
      UNION ALL SELECT kind, count(*)::integer FROM escalator_outbox
      WHERE workspace_id=$1 AND state='failed' AND completed_at > transaction_timestamp() - interval '7 days' GROUP BY 1`)
  ).map((row) => ({ key: workKindOf(row.key ?? ""), count: row.count }));
  return {
    windowDays: 7,
    failedDeliveries: nested(
      pagingChannelSchema.options,
      deliveryFailureSchema.options,
      deliveries,
      "unknown",
    ),
    uncoveredSteps: scalars.uncovered,
    exhaustedPages: scalars.exhausted,
    failedWork: fold(workKindSchema.options, failed),
  };
}
async function schemaVersion(query: Query) {
  const [row] = await query(
    "SELECT schema_version AS version FROM escalator_compatibility WHERE id=1 AND $1::text IS NOT NULL",
  );
  return typeof row?.version === "number" ? row.version : null;
}
const sections = [
  ["schemaVersion", schemaVersion],
  ["setup", setup],
  ["configuration", configuration],
  ["activity", activity],
  ["attention", attention],
] as const;

/** Read-only, scoped and bounded; it borrows one connection from the host's pool and runs
 * each section as its own short transaction, so one slow section only blanks itself. */
export class PostgresDiagnosticsReader implements DiagnosticsReader {
  private acquiring = false;
  constructor(private readonly pool: Pool) {}
  async read(
    workspaceId: WorkspaceId,
    signal: AbortSignal,
  ): Promise<DiagnosticsSections> {
    const scope = workspaceIdSchema.parse(workspaceId);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const checkout = AbortSignal.any([bounded, AbortSignal.timeout(1000)]);
    checkout.throwIfAborted();
    if (this.acquiring) throw new Error("Diagnostics connection unavailable");
    this.acquiring = true;
    const pending = Promise.resolve().then(() => {
      checkout.throwIfAborted();
      return this.pool.connect();
    });
    void pending.then(
      () => {
        this.acquiring = false;
      },
      () => {
        this.acquiring = false;
      },
    );
    const client = await acquire(pending, checkout);
    let released = false;
    const destroy = () => {
      if (!released) {
        released = true;
        client.release(true);
      }
    };
    const isReleased = () => released;
    bounded.addEventListener("abort", destroy, { once: true });
    if (bounded.aborted) destroy();
    const result: Record<string, unknown> = {};
    try {
      for (const [name, read] of sections) {
        if (released) break;
        result[name] = await this.section(
          client,
          scope,
          read,
          destroy,
          isReleased,
        );
      }
    } finally {
      bounded.removeEventListener("abort", destroy);
      if (!released) {
        released = true;
        client.release();
      }
    }
    return {
      schemaVersion:
        (result.schemaVersion as number | null | undefined) ?? null,
      setup: result.setup ?? null,
      configuration: result.configuration ?? null,
      activity: result.activity ?? null,
      attention: result.attention ?? null,
    };
  }
  private async section(
    client: PoolClient,
    scope: WorkspaceId,
    read: (query: Query) => Promise<unknown>,
    destroy: () => void,
    isReleased: () => boolean,
  ): Promise<unknown> {
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '1500ms'");
      await client.query("SET LOCAL lock_timeout = '500ms'");
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [
        scope,
      ]);
      const query: Query = async (sql) =>
        (await client.query(sql, [scope])).rows;
      const value = await read(query);
      await client.query("COMMIT");
      return value;
    } catch {
      if (isReleased()) return null;
      try {
        await client.query("ROLLBACK");
      } catch {
        destroy();
      }
      return null;
    }
  }
}
