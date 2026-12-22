import type { PoolClient } from "pg";
import {
  heartbeatSchema,
  heartbeatStateSchema,
  heartbeatReceiptSchema,
  heartbeatGrantSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type { HeartbeatRecordStore } from "@bitsentry-escalator/features/application";
import { encodeJsonb, listJsonbKeyset, readJsonb } from "./pg-jsonb.js";

export function postgresHeartbeatStore(
  connection: PoolClient,
  scope: WorkspaceId,
): HeartbeatRecordStore {
  return {
    get: (id, lock = false) =>
      readJsonb(
        connection,
        scope,
        "escalator_heartbeat_probe",
        "id",
        id,
        heartbeatSchema.parse,
        lock,
      ),
    list: (page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_heartbeat_probe",
        page,
        heartbeatSchema.parse,
      ),
    async put(value, expected) {
      const result =
        expected === null
          ? await connection.query(
              "INSERT INTO escalator_heartbeat_probe (workspace_id,id,source_id,service_id,environment_id,version,data) VALUES ($1,$2,$3,$4,$5,$6::bigint,$7::jsonb) ON CONFLICT (workspace_id,id) DO NOTHING",
              [
                scope,
                value.id,
                value.sourceId,
                value.serviceId,
                value.environmentId,
                value.version,
                encodeJsonb(value),
              ],
            )
          : await connection.query(
              "UPDATE escalator_heartbeat_probe SET version=$3::bigint,data=$4::jsonb WHERE workspace_id=$1 AND id=$2 AND version=$5::bigint",
              [scope, value.id, value.version, encodeJsonb(value), expected],
            );
      return result.rowCount === 1;
    },
    state: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_heartbeat_state",
        "probe_id",
        id,
        heartbeatStateSchema.parse,
      ),
    async putState(value) {
      await connection.query(
        "INSERT INTO escalator_heartbeat_state (workspace_id,probe_id,deadline_at,deadline_job_id,data) VALUES ($1,$2,$3::timestamptz,$4,$5::jsonb) ON CONFLICT (workspace_id,probe_id) DO UPDATE SET deadline_at=EXCLUDED.deadline_at,deadline_job_id=EXCLUDED.deadline_job_id,data=EXCLUDED.data",
        [
          scope,
          value.probeId,
          value.deadlineAt,
          value.deadlineJobId,
          encodeJsonb(value),
        ],
      );
    },
    async receipt(id, eventId) {
      const result = await connection.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM escalator_heartbeat_receipt WHERE workspace_id=$1 AND probe_id=$2 AND event_id=$3",
        [scope, id, eventId],
      );
      return result.rows[0]
        ? heartbeatReceiptSchema.parse({
            ...result.rows[0].data,
            workspaceId: scope,
          })
        : undefined;
    },
    async insertReceipt(value) {
      await connection.query(
        "INSERT INTO escalator_heartbeat_receipt (workspace_id,id,probe_id,event_id,grant_id,observed_at,accepted_at,data) VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8::jsonb)",
        [
          scope,
          value.id,
          value.probeId,
          value.eventId,
          value.grantId,
          value.observedAt,
          value.acceptedAt,
          encodeJsonb(value),
        ],
      );
    },
    grants: (probeId, page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_heartbeat_grant",
        page,
        heartbeatGrantSchema.parse,
        { column: "probe_id", value: probeId },
      ),
    grantByHash: (hash) =>
      readJsonb(
        connection,
        scope,
        "escalator_heartbeat_grant",
        "token_hash",
        hash,
        heartbeatGrantSchema.parse,
        true,
      ),
    grant: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_heartbeat_grant",
        "id",
        id,
        heartbeatGrantSchema.parse,
        true,
      ),
    async insertGrant(value) {
      await connection.query(
        "INSERT INTO escalator_heartbeat_grant (workspace_id,id,probe_id,token_hash,data) VALUES ($1,$2,$3,$4,$5::jsonb)",
        [scope, value.id, value.probeId, value.tokenHash, encodeJsonb(value)],
      );
    },
    async revokeGrant(id, now) {
      const result = await connection.query(
        "UPDATE escalator_heartbeat_grant SET data=jsonb_set(data,'{revokedAt}',COALESCE(NULLIF(data->'revokedAt','null'::jsonb),to_jsonb($3::text))) WHERE workspace_id=$1 AND id=$2",
        [scope, id, now],
      );
      return result.rowCount === 1;
    },
  };
}
