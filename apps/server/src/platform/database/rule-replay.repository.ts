import { postgresRuleBacktestStore } from "./postgres-rule-backtest.store.js";
import {
  withRuleBacktests,
  type RuleBacktestRepository,
  type RuleBacktestTransaction,
} from "@bitsentry-escalator/features/application";
import { postgresRuleReplayCaptureStore } from "./postgres-rule-replay-capture.store.js";
import type { Pool } from "pg";
import type { WorkspaceId } from "@bitsentry-escalator/features/contracts";
import {
  withRuleReplay,
  withRuleReplayCapture,
  type RuleReplayRepository,
  type RuleReplayCaptureRepository,
  type RuleReplayCaptureTransaction,
} from "@bitsentry-escalator/features/application";
import { PostgresFoundationRepository } from "./foundation.repository.js";
import { boundedScope } from "./scoped.js";
import { postgresRuleReplayStore } from "./postgres-rule-replay.store.js";
import { withBoundedRulePool } from "./bounded-rule-pool.js";
export class PostgresRuleReplayRepository
  implements
    RuleReplayRepository,
    RuleReplayCaptureRepository,
    RuleBacktestRepository
{
  constructor(private readonly pool: Pool) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (
      tx: RuleReplayCaptureTransaction & RuleBacktestTransaction,
    ) => Promise<T>,
  ): Promise<T> {
    return withBoundedRulePool(this.pool, (bounded) =>
      new PostgresFoundationRepository(bounded).withConnection(
        scope,
        async (base, db, guard) => {
          return work(
            withRuleBacktests(
              withRuleReplayCapture(
                withRuleReplay(base, postgresRuleReplayStore(db, scope), guard),
                postgresRuleReplayCaptureStore(db, scope),
                guard,
              ),
              postgresRuleBacktestStore(db, scope),
              guard,
            ),
          );
        },
        boundedScope,
      ),
    );
  }
}
