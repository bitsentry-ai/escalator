import type { Pool } from "pg";
import {
  signalTokenSchema,
  workspaceIdSchema,
  opaqueIdSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import {
  signalTransaction,
  type SignalRepository,
  type SignalTransaction,
} from "@bitsentry-escalator/features/application";
import { PostgresFoundationRepository } from "./foundation.repository.js";
import { scopedTransaction, boundedScope } from "./scoped.js";
import { postgresSignalStore } from "./postgres-signals.store.js";

export class PostgresSignalRepository implements SignalRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: SignalTransaction) => Promise<T>,
  ): Promise<T> {
    return this.foundation.withConnection(
      scope,
      async (base, connection, guard) => {
        return work(
          signalTransaction(
            base,
            postgresSignalStore(connection, scope),
            guard,
          ),
        );
      },
      boundedScope,
    );
  }
  async findTokenContext(hash: string) {
    signalTokenSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      {
        statementTimeout: "5s",
        lockTimeout: null,
        compatibility: "none",
      },
      async (connection) => {
        await connection.query(
          "SELECT set_config('app.signal_token_hash', $1, true)",
          [hash],
        );
        const result = await connection.query<{
          workspace_id: string;
          source_id: string;
          id: string;
        }>(
          "SELECT workspace_id,source_id,id FROM escalator_signal_token WHERE token_hash=$1",
          [hash],
        );
        const row = result.rows[0];
        const context = row
          ? {
              workspaceId: workspaceIdSchema.parse(row.workspace_id),
              sourceId: opaqueIdSchema.parse(row.source_id),
              id: opaqueIdSchema.parse(row.id),
            }
          : undefined;
        return context;
      },
    );
  }
}
