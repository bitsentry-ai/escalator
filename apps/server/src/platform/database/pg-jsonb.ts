import type { PoolClient } from "pg";
import type { WorkspaceId } from "@bitsentry-escalator/features/contracts";
import type { Page, PageRequest } from "@bitsentry-escalator/features/application";

export type JsonbTable =
  | "escalator_probe"
  | "escalator_probe_result"
  | "escalator_probe_state"
  | "escalator_probe_schedule"
  | "escalator_metric_monitor"
  | "escalator_metric_schedule"
  | "escalator_metric_observation"
  | "escalator_heartbeat_probe"
  | "escalator_heartbeat_state"
  | "escalator_heartbeat_grant"
  | "escalator_signal_source"
  | "escalator_signal_token"
  | "escalator_signal_event"
  | "escalator_detection_binding"
  | "escalator_detection_group"
  | "escalator_detection_alert"
  | "escalator_detection_processed"
  | "escalator_deploy_target"
  | "escalator_deploy_grant"
  | "escalator_incident"
  | "escalator_page"
  | "escalator_page_step"
  | "escalator_delivery"
  | "escalator_delivery_attempt"
  | "escalator_ack_grant"
  | "escalator_schedule"
  | "escalator_policy"
  | "escalator_contact"
  | "escalator_availability"
  | "escalator_schedule_preview"
  | "escalator_incident_label";

export type JsonbKeyColumn =
  | "id"
  | "probe_id"
  | "monitor_id"
  | "token_hash";

export type JsonbParentColumn =
  | "probe_id"
  | "source_id"
  | "incident_id"
  | "target_id"
  | "page_id"
  | "delivery_id"
  | "schedule_id"
  | "responder_id";

export const snake = (key: string) =>
  key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

export const encodeJsonb = (value: { workspaceId: string }) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== "workspaceId"),
    ),
  );

export function pageOf<T>(
  rows: T[],
  limit: number,
  idOf: (row: T) => string = (row) => (row as { id: string }).id,
): Page<T> {
  return {
    items: rows.slice(0, limit),
    next: rows.length > limit ? idOf(rows[limit - 1]) : null,
  };
}

export async function readJsonb<T>(
  db: PoolClient,
  scope: WorkspaceId,
  table: JsonbTable,
  keyColumn: JsonbKeyColumn,
  value: string,
  parse: (raw: Record<string, unknown>) => T,
  lock = false,
): Promise<T | undefined> {
  const result = await db.query<{ data: Record<string, unknown> }>(
    `SELECT data FROM ${table} WHERE workspace_id=$1 AND ${keyColumn}=$2${lock ? " FOR UPDATE" : ""}`,
    [scope, value],
  );
  return result.rows[0]
    ? parse({ ...result.rows[0].data, workspaceId: scope })
    : undefined;
}

export async function listJsonbKeyset<T extends { id: string }>(
  db: PoolClient,
  scope: WorkspaceId,
  table: JsonbTable,
  page: PageRequest,
  parse: (raw: Record<string, unknown>) => T,
  parent?: { column: JsonbParentColumn; value: string },
): Promise<Page<T>> {
  const filter = parent ? ` AND ${parent.column}=$4` : "";
  const result = await db.query<{ data: Record<string, unknown> }>(
    `SELECT data FROM ${table} WHERE workspace_id=$1 AND ($2::text IS NULL OR id>$2)${filter} ORDER BY id LIMIT $3`,
    parent
      ? [scope, page.after ?? null, page.limit + 1, parent.value]
      : [scope, page.after ?? null, page.limit + 1],
  );
  return pageOf(
    result.rows.map((row) => parse({ ...row.data, workspaceId: scope })),
    page.limit,
  );
}

export async function hasProviderSecret(
  db: PoolClient,
  scope: WorkspaceId,
  id: string,
  channel?: string,
): Promise<boolean> {
  const result =
    channel === undefined
      ? await db.query(
          "SELECT 1 FROM escalator_secret WHERE workspace_id=$1 AND id=$2 AND purpose='provider' AND disabled_at IS NULL FOR SHARE",
          [scope, id],
        )
      : await db.query(
          "SELECT 1 FROM escalator_secret WHERE workspace_id=$1 AND id=$2 AND disabled_at IS NULL AND purpose='provider' AND channel=$3 FOR SHARE",
          [scope, id, channel],
        );
  return result.rowCount === 1;
}

export async function lockAdvisory(
  db: PoolClient,
  key: readonly string[],
): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    JSON.stringify(key),
  ]);
}

/** Database time with the microseconds that a JavaScript `Date` would drop. */
export async function clockMicros(db: PoolClient): Promise<string> {
  const result = await db.query<{ now: string }>(
    `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now`,
  );
  return result.rows[0].now;
}

export async function clockIso(db: PoolClient): Promise<string> {
  const result = await db.query<{ now: Date }>(
    "SELECT clock_timestamp() AS now",
  );
  return result.rows[0].now.toISOString();
}
