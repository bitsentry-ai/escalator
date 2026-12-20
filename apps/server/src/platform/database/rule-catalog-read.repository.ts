import type { Pool } from "pg";
import type { WorkspaceId } from "@bitsentry-escalator/features/contracts";
import {
  withRuleCatalogRead,
  type RuleCatalogReadRepository,
  type RuleCatalogReadTransaction,
} from "@bitsentry-escalator/features/application";
import { PostgresFoundationRepository } from "./foundation.repository.js";
import { boundedScope } from "./scoped.js";
import { withBoundedRulePool } from "./bounded-rule-pool.js";
import { postgresRuleCatalogReadStore } from "./postgres-rule-catalog-read.store.js";
export class PostgresRuleCatalogReadRepository implements RuleCatalogReadRepository {
  constructor(private readonly pool: Pool) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RuleCatalogReadTransaction) => Promise<T>,
  ): Promise<T> {
    return withBoundedRulePool(this.pool, (bounded) =>
      new PostgresFoundationRepository(bounded).withConnection(
        scope,
        async (base, db, guard) => {
          return work(
            withRuleCatalogRead(
              base,
              postgresRuleCatalogReadStore(db, scope),
              guard,
            ),
          );
        },
        boundedScope,
      ),
    );
  }
}
