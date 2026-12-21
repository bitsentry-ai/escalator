import type { PoolClient } from "pg";
import {
  incidentLabelSchema,
  operationalIncidentSchema,
  serviceIdSchema,
  environmentIdSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type { IncidentLabelRecordStore } from "@bitsentry-escalator/features/application";
import { clockIso, encodeJsonb, pageOf, readJsonb } from "./pg-jsonb.js";

export function postgresRuleLabelStore(
  db: PoolClient,
  scope: WorkspaceId,
): IncidentLabelRecordStore {
  const tables = {
    metric: "escalator_metric_monitor",
    probe: "escalator_probe",
    signal: "escalator_signal_source",
  } as const;
  return {
    currentTime: () => clockIso(db),
    async lockStream(stream) {
      const result = await db.query<{
        id: string;
        service_id: string;
        environment_id: string;
      }>(
        `SELECT id,service_id,environment_id FROM ${tables[stream.kind]} WHERE workspace_id=$1 AND id=$2 FOR SHARE`,
        [scope, stream.id],
      );
      const row = result.rows[0];
      return row
        ? {
            workspaceId: scope,
            kind: stream.kind,
            id: row.id,
            serviceId: serviceIdSchema.parse(row.service_id),
            environmentId: environmentIdSchema.parse(row.environment_id),
          }
        : undefined;
    },
    incident: (id) =>
      readJsonb(
        db,
        scope,
        "escalator_incident",
        "id",
        id,
        operationalIncidentSchema.parse,
      ),
    get: (id, lock = false) =>
      readJsonb(
        db,
        scope,
        "escalator_incident_label",
        "id",
        id,
        incidentLabelSchema.parse,
        lock,
      ),
    async list(selection, page) {
      const result = await db.query<{ data: Record<string, unknown> }>(
        `SELECT data FROM escalator_incident_label WHERE workspace_id=$1 AND service_id=$2 AND environment_id=$3
         AND ($4::text IS NULL OR stream_kind=$4) AND ($5::text IS NULL OR stream_id=$5)
         AND ($6::text IS NULL OR status=$6) AND ($7::text IS NULL OR incident_id=$7) AND ($8::text IS NULL OR id>$8) ORDER BY id LIMIT $9`,
        [
          scope,
          selection.serviceId,
          selection.environmentId,
          selection.stream?.kind ?? null,
          selection.stream?.id ?? null,
          selection.status ?? null,
          selection.incidentId ?? null,
          page.after ?? null,
          page.limit + 1,
        ],
      );
      return pageOf(
        result.rows.map((row) =>
          incidentLabelSchema.parse({ ...row.data, workspaceId: scope }),
        ),
        page.limit,
      );
    },
    async put(value, expected) {
      if (value.workspaceId !== scope) throw new Error("Label scope mismatch");
      const payload = encodeJsonb(value);
      const result =
        expected === null
          ? await db.query(
              `INSERT INTO escalator_incident_label(workspace_id,id,service_id,environment_id,stream_kind,stream_id,incident_id,revision,status,created_by,reviewed_by,data)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::bigint,$9,$10,$11,$12::jsonb) ON CONFLICT(workspace_id,id) DO NOTHING`,
              [
                scope,
                value.id,
                value.serviceId,
                value.environmentId,
                value.stream.kind,
                value.stream.id,
                value.incidentId,
                BigInt(value.revision),
                value.status,
                value.createdBy,
                value.reviewedBy,
                payload,
              ],
            )
          : await db.query(
              `UPDATE escalator_incident_label SET revision=$3::bigint,status=$4,reviewed_by=$5,data=$6::jsonb WHERE workspace_id=$1 AND id=$2 AND revision=$7::bigint AND status='draft'`,
              [
                scope,
                value.id,
                BigInt(value.revision),
                value.status,
                value.reviewedBy,
                payload,
                BigInt(expected),
              ],
            );
      return result.rowCount === 1;
    },
  };
}
