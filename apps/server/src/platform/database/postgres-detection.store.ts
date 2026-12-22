import type { PoolClient } from "pg";
import {
  alertGroupSchema,
  alertStateSchema,
  processedSignalSchema,
  serviceEnvironmentSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type { DetectionRecordStore } from "@bitsentry-escalator/features/application";
import {
  encodeJsonb,
  listJsonbKeyset,
  lockAdvisory,
  readJsonb,
} from "./pg-jsonb.js";

export function postgresDetectionStore(
  connection: PoolClient,
  scope: WorkspaceId,
): DetectionRecordStore {
  return {
    async binding(serviceId, environmentId, lock = false) {
      const result = await connection.query<{ data: Record<string, unknown> }>(
        `SELECT data FROM escalator_detection_binding WHERE workspace_id=$1 AND service_id=$2 AND environment_id=$3${lock ? " FOR UPDATE" : ""}`,
        [scope, serviceId, environmentId],
      );
      return result.rows[0]
        ? serviceEnvironmentSchema.parse({
            ...result.rows[0].data,
            workspaceId: scope,
          })
        : undefined;
    },
    bindings: (page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_detection_binding",
        page,
        serviceEnvironmentSchema.parse,
      ),
    async putBinding(value, expected) {
      const result =
        expected === null
          ? await connection.query(
              "INSERT INTO escalator_detection_binding (workspace_id,id,service_id,environment_id,policy_id,version,data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (workspace_id,service_id,environment_id) DO NOTHING",
              [
                scope,
                value.id,
                value.serviceId,
                value.environmentId,
                value.policyId,
                value.version,
                encodeJsonb(value),
              ],
            )
          : await connection.query(
              "UPDATE escalator_detection_binding SET policy_id=$3,version=$4,data=$5 WHERE workspace_id=$1 AND id=$2 AND version=$6",
              [
                scope,
                value.id,
                value.policyId,
                value.version,
                encodeJsonb(value),
                expected,
              ],
            );
      return result.rowCount === 1;
    },
    async lockGroup(key) {
      // Row locks alone cannot serialize two transactions that both see no detection group.
      await lockAdvisory(connection, ["escalator-detection", scope, key]);
      return readJsonb(
        connection,
        scope,
        "escalator_detection_group",
        "id",
        key,
        alertGroupSchema.parse,
      );
    },
    async putGroup(value, expected) {
      const result =
        expected === null
          ? await connection.query(
              "INSERT INTO escalator_detection_group (workspace_id,id,service_id,environment_id,incident_id,revision,data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (workspace_id,id) DO NOTHING",
              [
                scope,
                value.id,
                value.serviceId,
                value.environmentId,
                value.incidentId,
                value.revision,
                encodeJsonb(value),
              ],
            )
          : await connection.query(
              "UPDATE escalator_detection_group SET incident_id=$3,revision=$4,data=$5 WHERE workspace_id=$1 AND id=$2 AND revision=$6",
              [
                scope,
                value.id,
                value.incidentId,
                value.revision,
                encodeJsonb(value),
                expected,
              ],
            );
      return result.rowCount === 1;
    },
    alert: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_detection_alert",
        "id",
        id,
        alertStateSchema.parse,
      ),
    async putAlert(value) {
      await connection.query(
        "INSERT INTO escalator_detection_alert (workspace_id,id,source_id,group_key,incident_id,last_signal_id,data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (workspace_id,id) DO UPDATE SET group_key=EXCLUDED.group_key,incident_id=EXCLUDED.incident_id,last_signal_id=EXCLUDED.last_signal_id,data=EXCLUDED.data",
        [
          scope,
          value.id,
          value.sourceId,
          value.groupKey,
          value.incidentId,
          value.lastSignalId,
          encodeJsonb(value),
        ],
      );
    },
    forIncident: (id, page) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_detection_alert",
        page,
        alertStateSchema.parse,
        { column: "incident_id", value: id },
      ),
    processed: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_detection_processed",
        "id",
        id,
        processedSignalSchema.parse,
      ),
    async recordProcessed(value) {
      await connection.query(
        "INSERT INTO escalator_detection_processed (workspace_id,id,source_id,incident_id,recorded_at,data) VALUES ($1,$2,$3,$4,$5,$6)",
        [
          scope,
          value.id,
          value.sourceId,
          value.incidentId,
          value.recordedAt,
          encodeJsonb(value),
        ],
      );
    },
  };
}
