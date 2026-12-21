import { RepositoryConnections } from "@bitsentry-escalator/features/investigation";
import { enqueueFirstPageInvestigation } from "./postgres-first-page-investigation.js";
import type { PoolClient } from "pg";
import type { WorkspaceId } from "@bitsentry-escalator/features/contracts";
import {
  acknowledgementGrantSchema,
  deliveryAttemptSchema,
  operationalIncidentSchema,
  operationalPageSchema,
  pageStepSchema,
  recipientDeliverySchema,
} from "@bitsentry-escalator/features/contracts";
import {
  incidentCursor,
  parseIncidentCursor,
  type Page,
  type PagingRecordKind,
  type PagingRecordMap,
  type PagingRecordStore,
} from "@bitsentry-escalator/features/application";
import {
  encodeJsonb,
  listJsonbKeyset,
  pageOf,
  readJsonb,
  snake,
} from "./pg-jsonb.js";

// Static identifiers only: caller input never selects a SQL table or column.
const tables = {
  incidents: {
    table: "escalator_incident",
    fields: ["serviceId", "environmentId"],
    schema: operationalIncidentSchema,
  },
  pages: {
    table: "escalator_page",
    fields: ["incidentId", "revision"],
    schema: operationalPageSchema,
  },
  steps: {
    table: "escalator_page_step",
    fields: ["pageId", "logicalStepId"],
    schema: pageStepSchema,
  },
  deliveries: {
    table: "escalator_delivery",
    fields: ["pageId", "stepId", "recipientId"],
    schema: recipientDeliverySchema,
  },
  attempts: {
    table: "escalator_delivery_attempt",
    fields: ["deliveryId", "attempt"],
    schema: deliveryAttemptSchema,
  },
  grants: {
    table: "escalator_ack_grant",
    fields: ["pageId", "recipientId", "attemptId", "tokenDigest", "expiresAt"],
    schema: acknowledgementGrantSchema,
  },
} as const;
const resolved = "(data->>'resolvedAt') IS NOT NULL";
const opened = "date_trunc('milliseconds', (data->>'openedAt')::timestamptz)";

export function postgresPagingStore(
  connection: PoolClient,
  scope: WorkspaceId,
  repositoryConnections = new RepositoryConnections(),
): PagingRecordStore {
  function parse<K extends PagingRecordKind>(
    kind: K,
    data: unknown,
  ): PagingRecordMap[K] {
    if (typeof data !== "object" || data === null || Array.isArray(data))
      throw new Error("Invalid paging row");
    return tables[kind].schema.parse({
      ...data,
      workspaceId: scope,
    }) as PagingRecordMap[K];
  }
  return {
    enqueueInvestigation: (incident) =>
      enqueueFirstPageInvestigation(
        connection,
        scope,
        incident,
        repositoryConnections,
      ),
    get: (kind, id, lock = false) =>
      readJsonb(
        connection,
        scope,
        tables[kind].table,
        "id",
        id,
        (raw) => parse(kind, raw),
        lock,
      ),
    async list(kind, query, parentId) {
      if (kind === "incidents" && parentId === undefined) {
        const after =
          query.after === undefined
            ? undefined
            : parseIncidentCursor(query.after);
        const result = await connection.query<{ data: unknown }>(
          `SELECT data FROM escalator_incident WHERE workspace_id=$1 AND ($2::boolean IS NULL OR ${resolved} > $2 OR (${resolved} = $2 AND (${opened} < $3::timestamptz OR (${opened} = $3::timestamptz AND id > $4::text)))) ORDER BY ${resolved}, ${opened} DESC, id LIMIT $5`,
          [
            scope,
            after?.resolved ?? null,
            after ? new Date(after.openedAt).toISOString() : null,
            after?.id ?? null,
            query.limit + 1,
          ],
        );
        return pageOf(
          result.rows.map((row) => parse("incidents", row.data)),
          query.limit,
          incidentCursor,
        ) as Page<PagingRecordMap[typeof kind]>;
      }
      if (
        parentId !== undefined &&
        !["steps", "deliveries", "attempts"].includes(kind)
      )
        throw new Error("Unsupported paging parent filter");
      return listJsonbKeyset(
        connection,
        scope,
        tables[kind].table,
        query,
        (raw) => parse(kind, raw),
        parentId === undefined
          ? undefined
          : {
              column: kind === "attempts" ? "delivery_id" : "page_id",
              value: parentId,
            },
      );
    },
    async listAttemptsForDeliveries(deliveryIds, query) {
      const unique = [...new Set(deliveryIds)];
      if (!unique.length) return { items: [], next: null };
      const result = await connection.query<{ data: unknown }>(
        `SELECT data FROM escalator_delivery_attempt
         WHERE workspace_id=$1 AND delivery_id = ANY($2::text[])
           AND ($3::text IS NULL OR (delivery_id, id) > ($3::text, $4::text))
         ORDER BY delivery_id, id
         LIMIT $5`,
        [
          scope,
          unique,
          query.after?.deliveryId ?? null,
          query.after?.id ?? null,
          query.limit + 1,
        ],
      );
      const rows = result.rows.map((row) => parse("attempts", row.data));
      const items = rows.slice(0, query.limit);
      const last = items[items.length - 1];
      return {
        items,
        next:
          rows.length > query.limit && last
            ? { deliveryId: last.deliveryId, id: last.id }
            : null,
      };
    },
    async insert(kind, value) {
      const definition = tables[kind];
      const record: Record<string, unknown> = value;
      const columns = [
        "workspace_id",
        "id",
        "data",
        ...definition.fields.map(snake),
      ];
      const values = [
        scope,
        value.id,
        encodeJsonb(value),
        ...definition.fields.map((field) => record[field]),
      ];
      await connection.query(
        `INSERT INTO ${definition.table} (${columns.join(",")}) VALUES (${values.map((_, i) => `$${i + 1}`).join(",")})`,
        values,
      );
    },
    async replace(kind, value) {
      const values: unknown[] = [scope, value.id, encodeJsonb(value)];
      const revision = kind === "pages" ? ", revision=$4" : "";
      if (kind === "pages")
        values.push((value as PagingRecordMap["pages"]).revision);
      const result = await connection.query(
        `UPDATE ${tables[kind].table} SET data=$3${revision} WHERE workspace_id=$1 AND id=$2`,
        values,
      );
      if (result.rowCount !== 1)
        throw new Error("Locked paging record disappeared");
    },
    async findGrant(tokenDigest) {
      const result = await connection.query<{ data: unknown }>(
        "SELECT data FROM escalator_ack_grant WHERE workspace_id=$1 AND token_digest=$2 AND expires_at > clock_timestamp()",
        [scope, tokenDigest],
      );
      return result.rows[0] ? parse("grants", result.rows[0].data) : undefined;
    },
  };
}
