import type { PoolClient } from "pg";
import type { WorkspaceId } from "@bitsentry-escalator/features/contracts";
import {
  scheduleSchema,
  configuredPolicySchema,
  configuredContactSchema,
  availabilitySchema,
  schedulePreviewSchema,
} from "@bitsentry-escalator/features/contracts";
import type {
  ConfigurationKind,
  ConfigurationRecordMap,
  ConfigurationRecordStore,
} from "@bitsentry-escalator/features/application";
import {
  encodeJsonb,
  hasProviderSecret,
  listJsonbKeyset,
  readJsonb,
  snake,
} from "./pg-jsonb.js";

const tables = {
  schedules: {
    table: "escalator_schedule",
    fields: ["serviceId", "version"],
    schema: scheduleSchema,
  },
  policies: {
    table: "escalator_policy",
    fields: [
      "serviceId",
      "version",
      "primaryScheduleId",
      "peerScheduleId",
      "primaryPreviewId",
      "peerPreviewId",
    ],
    schema: configuredPolicySchema,
  },
  contacts: {
    table: "escalator_contact",
    fields: ["responderId", "secretId", "version"],
    schema: configuredContactSchema,
  },
  availability: {
    table: "escalator_availability",
    fields: ["version"],
    schema: availabilitySchema,
  },
  previews: {
    table: "escalator_schedule_preview",
    fields: ["scheduleId", "serviceId", "scheduleVersion"],
    schema: schedulePreviewSchema,
  },
} as const;

export function postgresConfigurationStore(
  connection: PoolClient,
  scope: WorkspaceId,
): ConfigurationRecordStore {
  function parse<K extends ConfigurationKind>(
    kind: K,
    data: unknown,
  ): ConfigurationRecordMap[K] {
    if (typeof data !== "object" || data === null || Array.isArray(data))
      throw new Error("Invalid configuration row");
    return tables[kind].schema.parse({
      ...data,
      workspaceId: scope,
    }) as ConfigurationRecordMap[K];
  }
  return {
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
    list(kind, query, parentId) {
      if (parentId !== undefined && !["previews", "contacts"].includes(kind))
        return Promise.reject(new Error("Unsupported paging parent filter"));
      return listJsonbKeyset(
        connection,
        scope,
        tables[kind].table,
        query,
        (raw) => parse(kind, raw),
        parentId === undefined
          ? undefined
          : {
              column: kind === "previews" ? "schedule_id" : "responder_id",
              value: parentId,
            },
      );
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
      const record: Record<string, unknown> = value;
      const definition = tables[kind];
      const values = [
        scope,
        value.id,
        encodeJsonb(value),
        ...definition.fields.map((field) => record[field]),
      ];
      const sets = definition.fields.map(
        (field, index) => `${snake(field)}=$${index + 4}`,
      );
      const result = await connection.query(
        `UPDATE ${definition.table} SET data=$3,${sets.join(",")} WHERE workspace_id=$1 AND id=$2 AND version=$${values.length + 1}`,
        [...values, value.version - 1],
      );
      if (result.rowCount !== 1)
        throw new Error("Configuration replacement conflict");
    },
    async routingContacts(id) {
      const result = await connection.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM escalator_contact WHERE workspace_id=$1 AND responder_id=$2 ORDER BY id",
        [scope, id],
      );
      return result.rows.map((row) => ({ ...row.data, workspaceId: scope }));
    },
    async routingContactsFor(ids) {
      const unique = [...new Set(ids)];
      const grouped = new Map<string, unknown[]>();
      if (!unique.length) return grouped;
      const result = await connection.query<{
        responder_id: string;
        data: Record<string, unknown>;
      }>(
        "SELECT responder_id, data FROM escalator_contact WHERE workspace_id=$1 AND responder_id = ANY($2::text[]) ORDER BY responder_id, id",
        [scope, unique],
      );
      for (const row of result.rows) {
        const list = grouped.get(row.responder_id) ?? [];
        list.push({ ...row.data, workspaceId: scope });
        grouped.set(row.responder_id, list);
      }
      return grouped;
    },
    async contactCount(id) {
      await connection.query(
        "SELECT id FROM escalator_responder WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
        [scope, id],
      );
      const result = await connection.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM escalator_contact WHERE workspace_id=$1 AND responder_id=$2",
        [scope, id],
      );
      return Number(result.rows[0].count);
    },
    secretExists: (id, channel) =>
      hasProviderSecret(connection, scope, id, channel),
  };
}
