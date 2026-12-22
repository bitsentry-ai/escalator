import type { PoolClient } from "pg";
import {
  deploymentTargetSchema,
  deploymentTokenSchema,
  deploymentEntrySchema,
  deploymentReceiptSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type { DeploymentRecordStore } from "@bitsentry-escalator/features/application";
import { postgresConfigurationStore } from "./postgres-configuration.store.js";
import {
  clockIso,
  encodeJsonb,
  listJsonbKeyset,
  pageOf,
  readJsonb,
} from "./pg-jsonb.js";

type FlatRow = { data: Record<string, unknown> };
type EntryRow = FlatRow & {
  target_id: string;
  policy: Record<string, unknown>;
};

export function postgresDeploymentStore(
  connection: PoolClient,
  scope: WorkspaceId,
): DeploymentRecordStore {
  const configuration = postgresConfigurationStore(connection, scope);
  const entry = (row: EntryRow) =>
    deploymentEntrySchema.parse({
      targetId: row.target_id,
      deployment: { ...row.data, workspaceId: scope },
      policy: { ...row.policy, workspaceId: scope },
    });
  return {
    currentTime: () => clockIso(connection),
    getPolicy: (id) => configuration.get("policies", id, true),
    getTarget: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_deploy_target",
        "id",
        id,
        deploymentTargetSchema.parse,
        true,
      ),
    listTargets: (query) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_deploy_target",
        query,
        deploymentTargetSchema.parse,
      ),
    async insertTarget(value) {
      await connection.query(
        "INSERT INTO escalator_deploy_target(workspace_id,id,service_id,environment_id,policy_id,revision,data) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)",
        [
          scope,
          value.id,
          value.serviceId,
          value.environmentId,
          value.policyId,
          value.revision,
          encodeJsonb(value),
        ],
      );
    },
    async replaceTarget(value, expected) {
      const result = await connection.query(
        "UPDATE escalator_deploy_target SET policy_id=$3,revision=$4,data=$5::jsonb WHERE workspace_id=$1 AND id=$2 AND revision=$6",
        [
          scope,
          value.id,
          value.policyId,
          value.revision,
          encodeJsonb(value),
          expected,
        ],
      );
      return result.rowCount === 1;
    },
    getTokenByHash: (hash) =>
      readJsonb(
        connection,
        scope,
        "escalator_deploy_grant",
        "token_hash",
        hash,
        deploymentTokenSchema.parse,
        true,
      ),
    getToken: (id) =>
      readJsonb(
        connection,
        scope,
        "escalator_deploy_grant",
        "id",
        id,
        deploymentTokenSchema.parse,
        true,
      ),
    listTokens: (targetId, query) =>
      listJsonbKeyset(
        connection,
        scope,
        "escalator_deploy_grant",
        query,
        deploymentTokenSchema.parse,
        { column: "target_id", value: targetId },
      ),
    async insertToken(value) {
      await connection.query(
        "INSERT INTO escalator_deploy_grant(workspace_id,id,target_id,token_hash,mapped_deployer_id,data) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [
          scope,
          value.id,
          value.targetId,
          value.tokenHash,
          value.mappedDeployerId,
          encodeJsonb(value),
        ],
      );
    },
    async revokeToken(id, at) {
      const result = await connection.query(
        "UPDATE escalator_deploy_grant SET data=jsonb_set(data,'{revokedAt}',to_jsonb($3::text)) WHERE workspace_id=$1 AND id=$2 AND data->>'revokedAt' IS NULL",
        [scope, id, at],
      );
      return result.rowCount === 1;
    },
    async getDeployment(targetId, id) {
      const result = await connection.query<EntryRow>(
        "SELECT target_id,data,policy FROM escalator_deployment WHERE workspace_id=$1 AND target_id=$2 AND id=$3 FOR UPDATE",
        [scope, targetId, id],
      );
      return result.rows[0] ? entry(result.rows[0]) : undefined;
    },
    async findDeployment(targetId, source, externalId) {
      const result = await connection.query<EntryRow>(
        "SELECT target_id,data,policy FROM escalator_deployment WHERE workspace_id=$1 AND target_id=$2 AND source=$3 AND external_id=$4 FOR UPDATE",
        [scope, targetId, source, externalId],
      );
      return result.rows[0] ? entry(result.rows[0]) : undefined;
    },
    async listDeployments(targetId, query) {
      const result = await connection.query<EntryRow>(
        "SELECT target_id,data,policy FROM escalator_deployment WHERE workspace_id=$1 AND target_id=$2 AND ($3::text IS NULL OR id>$3) ORDER BY id LIMIT $4",
        [scope, targetId, query.after ?? null, query.limit + 1],
      );
      return pageOf(
        result.rows.map(entry),
        query.limit,
        (value) => value.deployment.id,
      );
    },
    async insertDeployment(value) {
      const d = value.deployment;
      await connection.query(
        "INSERT INTO escalator_deployment(workspace_id,id,target_id,service_id,environment_id,token_id,mapped_deployer_id,policy_id,source,external_id,revision,status,started_at,timeout_at,data,policy) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb)",
        [
          scope,
          d.id,
          value.targetId,
          d.serviceId,
          d.environmentId,
          d.tokenId,
          d.mappedDeployerId,
          value.policy.id,
          d.source,
          d.externalId,
          d.revision,
          d.status,
          d.startedAt,
          d.timeoutAt,
          encodeJsonb(d),
          encodeJsonb(value.policy),
        ],
      );
    },
    async replaceDeployment(targetId, value, expected) {
      const result = await connection.query(
        "UPDATE escalator_deployment SET revision=$4,status=$5,data=$6::jsonb WHERE workspace_id=$1 AND target_id=$2 AND id=$3 AND revision=$7",
        [
          scope,
          targetId,
          value.id,
          value.revision,
          value.status,
          encodeJsonb(value),
          expected,
        ],
      );
      return result.rowCount === 1;
    },
    async getReceipt(targetId, key) {
      const result = await connection.query<FlatRow>(
        "SELECT data FROM escalator_deploy_receipt WHERE workspace_id=$1 AND target_id=$2 AND idempotency_key=$3",
        [scope, targetId, key],
      );
      return result.rows[0]
        ? deploymentReceiptSchema.parse({
            ...result.rows[0].data,
            workspaceId: scope,
          })
        : undefined;
    },
    async insertReceipt(value) {
      await connection.query(
        "INSERT INTO escalator_deploy_receipt(workspace_id,target_id,idempotency_key,token_id,deployment_id,request_hash,data) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)",
        [
          scope,
          value.targetId,
          value.key,
          value.tokenId,
          value.result.state === "rejected" ? null : value.result.deploymentId,
          value.requestHash,
          encodeJsonb(value),
        ],
      );
    },
  };
}
