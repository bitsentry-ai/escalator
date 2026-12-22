import type { PoolClient } from "pg";
import {
  signalSourceSchema,
  signalTokenSchema,
  signalEventSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type { SignalRecordStore } from "@bitsentry-escalator/features/application";
import {
  clockIso,
  encodeJsonb,
  hasProviderSecret,
  listJsonbKeyset,
  readJsonb,
} from "./pg-jsonb.js";

export function postgresSignalStore(
  connection: PoolClient,
  scope: WorkspaceId,
): SignalRecordStore {
  return {
    currentTime: () => clockIso(connection),
    getSource: (id, lock = false) =>
      readJsonb(
        connection,
        scope,
        "escalator_signal_source",
        "id",
        id,
        signalSourceSchema.parse,
        lock,
      ),
    listSources: (page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_signal_source",
        page,
        signalSourceSchema.parse,
      ),
    async insertSource(value) {
      await connection.query(
        "INSERT INTO escalator_signal_source (workspace_id,id,service_id,environment_id,auth_secret_id,version,data) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [
          scope,
          value.id,
          value.serviceId,
          value.environmentId,
          value.authSecretId,
          value.version,
          encodeJsonb(value),
        ],
      );
    },
    async replaceSource(value, expected) {
      const result = await connection.query(
        "UPDATE escalator_signal_source SET data=$3,version=$4,auth_secret_id=$5 WHERE workspace_id=$1 AND id=$2 AND version=$6",
        [
          scope,
          value.id,
          encodeJsonb(value),
          value.version,
          value.authSecretId,
          expected,
        ],
      );
      return result.rowCount === 1;
    },
    hasSecret: (id) => hasProviderSecret(connection, scope, id),
    listTokens: (sourceId, page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_signal_token",
        page,
        signalTokenSchema.parse,
        { column: "source_id", value: sourceId },
      ),
    getTokenByHash: (hash) =>
      readJsonb(
        connection,
        scope,
        "escalator_signal_token",
        "token_hash",
        hash,
        signalTokenSchema.parse,
      ),
    getToken: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_signal_token",
        "id",
        id,
        signalTokenSchema.parse,
      ),
    async insertToken(value) {
      await connection.query(
        "INSERT INTO escalator_signal_token (workspace_id,id,source_id,token_hash,data) VALUES ($1,$2,$3,$4,$5)",
        [scope, value.id, value.sourceId, value.tokenHash, encodeJsonb(value)],
      );
    },
    async revokeToken(id, at) {
      const result = await connection.query(
        "UPDATE escalator_signal_token SET data=jsonb_set(data,'{revokedAt}',to_jsonb($3::text)) WHERE workspace_id=$1 AND id=$2 AND data->>'revokedAt' IS NULL",
        [scope, id, at],
      );
      if (result.rowCount === 1) return true;
      const existing = await connection.query(
        "SELECT 1 FROM escalator_signal_token WHERE workspace_id=$1 AND id=$2",
        [scope, id],
      );
      return existing.rowCount === 1;
    },
    getSignal: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_signal_event",
        "id",
        id,
        signalEventSchema.parse,
      ),
    async insertSignal(value) {
      const result = await connection.query(
        "INSERT INTO escalator_signal_event (workspace_id,id,source_id,event_id,observed_at,received_at,data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (workspace_id,source_id,event_id) DO NOTHING",
        [
          scope,
          value.id,
          value.sourceId,
          value.eventId,
          value.observedAt,
          value.receivedAt,
          encodeJsonb(value),
        ],
      );
      return result.rowCount === 1 ? "inserted" : "duplicate";
    },
  };
}
