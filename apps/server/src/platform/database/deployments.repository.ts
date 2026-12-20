import type { Pool } from "pg";
import {
  deploymentTokenSchema,
  workspaceIdSchema,
  opaqueIdSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import {
  deploymentTransaction,
  type DeploymentRepository,
  type DeploymentTransaction,
} from "@bitsentry-escalator/features/application";
import { PostgresFoundationRepository } from "./foundation.repository.js";
import { scopedTransaction, deploymentScope } from "./scoped.js";
import { postgresDeploymentStore } from "./postgres-deployments.store.js";
export class PostgresDeploymentRepository implements DeploymentRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: DeploymentTransaction) => Promise<T>,
  ): Promise<T> {
    return this.foundation.withConnection(
      scope,
      async (base, connection, guard) => {
        return work(
          deploymentTransaction(
            base,
            postgresDeploymentStore(connection, scope),
            guard,
          ),
        );
      },
      deploymentScope,
    );
  }
  async findTokenContext(hash: string) {
    deploymentTokenSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      {
        statementTimeout: "5s",
        compatibility: "none",
      },
      async (connection) => {
        await connection.query(
          "SELECT set_config('app.deployment_token_hash',$1,true)",
          [hash],
        );
        const result = await connection.query<{
          workspace_id: string;
          target_id: string;
          id: string;
        }>(
          "SELECT workspace_id,target_id,id FROM escalator_deploy_grant WHERE token_hash=$1",
          [hash],
        );
        const row = result.rows[0];
        const context = row
          ? {
              workspaceId: workspaceIdSchema.parse(row.workspace_id),
              targetId: opaqueIdSchema.parse(row.target_id),
              id: opaqueIdSchema.parse(row.id),
            }
          : undefined;
        return context;
      },
    );
  }
}
