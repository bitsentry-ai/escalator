import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { RepositoryConnections } from "@bitsentry-escalator/features/investigation";
import {
  deploymentTokenSchema,
  heartbeatGrantSchema,
  opaqueIdSchema,
  replayCoverageQuerySchema,
  replayCoverageSnapshotSchema,
  replayRetentionPolicySchema,
  ruleHistoryQuerySchema,
  ruleHistorySnapshotSchema,
  signalTokenSchema,
  workspaceIdSchema,
  type ReplayCoverageQuery,
  type RuleHistoryQuery,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import {
  configurationTransaction,
  coverageTransaction,
  deploymentTransaction,
  detectionTransaction,
  evaluateWatchProjection,
  heartbeatTransaction,
  investigationSettingsTransaction,
  metricsTransaction,
  pagingTransaction,
  PersistenceError,
  probeTransaction,
  retentionPolicyTransaction,
  RuleProposalLeaseFence,
  signalTransaction,
  watchIncidentCorrelation,
  withDeploymentBaseline,
  withDeploymentTimeout,
  withDeploymentWatches,
  withDeploymentWatchJobs,
  withIncidentLabels,
  withLiveRules,
  withRuleBacktests,
  withRuleCatalog,
  withRuleCatalogRead,
  withRuleProposals,
  withRuleReplay,
  withRuleReplayCapture,
  withRuleResults,
  withWatchCadence,
  type BaselineTransaction,
  type ConfigurationRepository,
  type ConfigurationTransaction,
  type CoverageRepository,
  type CoverageTransaction,
  type DeploymentRepository,
  type DeploymentTransaction,
  type DeploymentWatchRepository,
  type DeploymentWatchTransaction,
  type DetectionRepository,
  type DetectionTransaction,
  type FoundationTransaction,
  type HeartbeatRepository,
  type HeartbeatTransaction,
  type IncidentLabelRepository,
  type IncidentLabelTransaction,
  type InvestigationSettingsRepository,
  type InvestigationSettingsTransaction,
  type MetricsRepository,
  type MetricsTransaction,
  type PagingRepository,
  type PagingTransaction,
  type ProbeRepository,
  type ProbeTransaction,
  type ReplayCoverageRepository,
  type RetentionPolicyRepository,
  type RetentionPolicyTransaction,
  type RuleBacktestRepository,
  type RuleBacktestTransaction,
  type RuleCatalogReadRepository,
  type RuleCatalogReadTransaction,
  type RuleCatalogRepository,
  type RuleCatalogTransaction,
  type RuleHistoryRepository,
  type RuleLiveRepository,
  type RuleLiveTransaction,
  type RuleProposalRepository,
  type RuleProposalTransaction,
  type RuleReplayCaptureRepository,
  type RuleReplayCaptureTransaction,
  type RuleReplayRepository,
  type RuleResultsRepository,
  type RuleResultsTransaction,
  type SignalRepository,
  type SignalTransaction,
  type StuckDeploymentRepository,
  type StuckDeploymentTransaction,
  type TransactionGuard,
  type WatchCadenceRepository,
  type WatchCadenceTransaction,
  type WatchRuntimeRepository,
  type WatchRuntimeTransaction,
} from "@bitsentry-escalator/features/application";
import { PostgresFoundationRepository } from "./foundation.repository.js";
import {
  boundedScope,
  deploymentScope,
  scopedTransaction,
  type ScopeOptions,
} from "./scoped.js";
import { withBoundedRulePool } from "./bounded-rule-pool.js";
import { investigationTransaction } from "./investigation-transaction.js";
import { coverageSql } from "./coverage-sql.js";
import { ruleHistorySql } from "./rule-history-sql.js";
import { postgresPagingStore } from "./postgres-paging.store.js";
import { postgresConfigurationStore } from "./postgres-configuration.store.js";
import { postgresSignalStore } from "./postgres-signals.store.js";
import { postgresDetectionStore } from "./postgres-detection.store.js";
import { postgresProbeStore } from "./postgres-probes.store.js";
import { postgresMetricsStore } from "./postgres-metrics.store.js";
import { postgresHeartbeatStore } from "./postgres-heartbeats.store.js";
import { postgresDeploymentStore } from "./postgres-deployments.store.js";
import { postgresCoverageStore } from "./postgres-deployment-coverage.store.js";
import { postgresDeploymentBaselineStore } from "./postgres-deployment-baseline.store.js";
import { postgresDeploymentWatchStore } from "./postgres-deployment-watch.store.js";
import { postgresWatchCadenceStore } from "./postgres-watch-cadence.store.js";
import { readPostgresWatchEvidence } from "./postgres-watch-evidence.store.js";
import { readPostgresWatchOverlaps } from "./postgres-watch-overlaps.store.js";
import { postgresInvestigationSettingsStore } from "./postgres-investigation-settings.store.js";
import { postgresRuleLabelStore } from "./postgres-rule-labels.store.js";
import { postgresRuleResultsStore } from "./postgres-rule-results.store.js";
import { postgresRuleCatalogReadStore } from "./postgres-rule-catalog-read.store.js";
import { postgresRuleReplayStore } from "./postgres-rule-replay.store.js";
import { postgresRuleReplayCaptureStore } from "./postgres-rule-replay-capture.store.js";
import { postgresRuleBacktestStore } from "./postgres-rule-backtest.store.js";
import { postgresRulePolicyStore } from "./postgres-rule-policy.store.js";
import { postgresRuleCatalogStore } from "./postgres-rule-catalog.store.js";
import { postgresRuleReviewEvidence } from "./postgres-rule-review-evidence.js";
import {
  postgresRuleLiveStore,
  type PostgresRulePolicyStore,
} from "./postgres-rule-live.store.js";
import { postgresRuleProposalStore } from "./postgres-rule-proposal.store.js";
import { postgresProposalWorkFence } from "./postgres-proposal-work-fence.js";

type TxBuilder<Tx> = (
  base: FoundationTransaction,
  db: PoolClient,
  guard: TransactionGuard,
  scope: WorkspaceId,
) => Tx;

abstract class ScopedRepository<Tx> {
  protected readonly foundation: PostgresFoundationRepository;
  constructor(
    protected readonly pool: Pool,
    private readonly options: ScopeOptions | undefined,
    private readonly build: TxBuilder<Tx>,
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(scope: WorkspaceId, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.foundation.withConnection(
      scope,
      (base, db, guard) => work(this.build(base, db, guard, scope)),
      this.options,
    );
  }
}

abstract class DeploymentScopedRepository<Tx> extends ScopedRepository<Tx> {
  constructor(pool: Pool, build: TxBuilder<Tx>) {
    super(pool, deploymentScope, build);
  }
  findTokenContext(hash: string) {
    deploymentTokenSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      { statementTimeout: "5s", compatibility: "none" },
      async (db) => {
        await db.query("SELECT set_config('app.deployment_token_hash',$1,true)", [hash]);
        const row = (
          await db.query<{ workspace_id: string; target_id: string; id: string }>(
            "SELECT workspace_id,target_id,id FROM escalator_deploy_grant WHERE token_hash=$1",
            [hash],
          )
        ).rows[0];
        return row
          ? {
              workspaceId: workspaceIdSchema.parse(row.workspace_id),
              targetId: opaqueIdSchema.parse(row.target_id),
              id: opaqueIdSchema.parse(row.id),
            }
          : undefined;
      },
    );
  }
}

abstract class BoundedRuleRepository<Tx> {
  constructor(
    private readonly pool: Pool,
    private readonly build: TxBuilder<Tx>,
  ) {}
  transaction<T>(scope: WorkspaceId, work: (tx: Tx) => Promise<T>): Promise<T> {
    return withBoundedRulePool(this.pool, (bounded) =>
      new PostgresFoundationRepository(bounded).withConnection(
        scope,
        (base, db, guard) => work(this.build(base, db, guard, scope)),
        boundedScope,
      ),
    );
  }
}

const buildDetectionTx = (
  base: FoundationTransaction,
  db: PoolClient,
  guard: TransactionGuard,
  scope: WorkspaceId,
  repos: RepositoryConnections,
  paging = pagingTransaction(base, postgresPagingStore(db, scope, repos), guard),
) => {
  const configuration = configurationTransaction(
    paging,
    postgresConfigurationStore(db, scope),
    guard,
  );
  const signals = signalTransaction(base, postgresSignalStore(db, scope), guard);
  return {
    signals,
    detection: detectionTransaction(
      { ...configuration, ...signals },
      postgresDetectionStore(db, scope),
      guard,
    ),
  };
};

const buildDeploymentWatchBase = (
  base: FoundationTransaction,
  db: PoolClient,
  guard: TransactionGuard,
  scope: WorkspaceId,
  repos: RepositoryConnections,
) => {
  const paging = pagingTransaction(base, postgresPagingStore(db, scope, repos), guard);
  const deployments = deploymentTransaction(paging, postgresDeploymentStore(db, scope), guard);
  return {
    paging,
    deployments,
    watch: withDeploymentWatches(
      withDeploymentBaseline({ ...paging, ...deployments }, postgresDeploymentBaselineStore(db, scope), guard),
      postgresDeploymentWatchStore(db, scope, repos),
      guard,
    ),
  };
};

export class PostgresPagingRepository
  extends ScopedRepository<PagingTransaction>
  implements PagingRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, undefined, (base, db, guard, scope) =>
      pagingTransaction(base, postgresPagingStore(db, scope, repos), guard),
    );
  }
}

export class PostgresConfigurationRepository
  extends ScopedRepository<ConfigurationTransaction>
  implements ConfigurationRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, undefined, (base, db, guard, scope) =>
      configurationTransaction(
        pagingTransaction(base, postgresPagingStore(db, scope, repos), guard),
        postgresConfigurationStore(db, scope),
        guard,
      ),
    );
  }
}

export class PostgresSignalRepository
  extends ScopedRepository<SignalTransaction>
  implements SignalRepository
{
  constructor(pool: Pool) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      signalTransaction(base, postgresSignalStore(db, scope), guard),
    );
  }
  findTokenContext(hash: string) {
    signalTokenSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      { statementTimeout: "5s", lockTimeout: null, compatibility: "none" },
      async (db) => {
        await db.query("SELECT set_config('app.signal_token_hash', $1, true)", [hash]);
        const row = (
          await db.query<{ workspace_id: string; source_id: string; id: string }>(
            "SELECT workspace_id,source_id,id FROM escalator_signal_token WHERE token_hash=$1",
            [hash],
          )
        ).rows[0];
        return row
          ? {
              workspaceId: workspaceIdSchema.parse(row.workspace_id),
              sourceId: opaqueIdSchema.parse(row.source_id),
              id: opaqueIdSchema.parse(row.id),
            }
          : undefined;
      },
    );
  }
}

export class PostgresDetectionRepository
  extends ScopedRepository<DetectionTransaction>
  implements DetectionRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      buildDetectionTx(base, db, guard, scope, repos).detection,
    );
  }
}

export class PostgresProbeRepository
  extends ScopedRepository<ProbeTransaction>
  implements ProbeRepository
{
  constructor(pool: Pool) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      probeTransaction(
        signalTransaction(base, postgresSignalStore(db, scope), guard),
        postgresProbeStore(db, scope),
        guard,
      ),
    );
  }
}

export class PostgresMetricsRepository
  extends ScopedRepository<MetricsTransaction>
  implements MetricsRepository
{
  constructor(pool: Pool) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      metricsTransaction(
        signalTransaction(base, postgresSignalStore(db, scope), guard),
        postgresMetricsStore(db, scope),
        guard,
      ),
    );
  }
}

export class PostgresHeartbeatRepository
  extends ScopedRepository<HeartbeatTransaction>
  implements HeartbeatRepository
{
  constructor(pool: Pool) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      heartbeatTransaction(
        signalTransaction(base, postgresSignalStore(db, scope), guard),
        postgresHeartbeatStore(db, scope),
        guard,
      ),
    );
  }
  findGrantContext(hash: string) {
    heartbeatGrantSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      { statementTimeout: "5s", lockTimeout: null, compatibility: "none" },
      async (db) => {
        await db.query("SELECT set_config('app.heartbeat_token_hash', $1, true)", [hash]);
        const row = (
          await db.query<{ workspace_id: string; probe_id: string }>(
            "SELECT workspace_id,probe_id FROM escalator_heartbeat_grant WHERE token_hash=$1",
            [hash],
          )
        ).rows[0];
        return row
          ? {
              workspaceId: workspaceIdSchema.parse(row.workspace_id),
              probeId: opaqueIdSchema.parse(row.probe_id),
            }
          : undefined;
      },
    );
  }
}

export class PostgresDeploymentRepository
  extends DeploymentScopedRepository<DeploymentTransaction>
  implements DeploymentRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) =>
      deploymentTransaction(base, postgresDeploymentStore(db, scope), guard),
    );
  }
}

export class PostgresCoverageRepository
  extends DeploymentScopedRepository<CoverageTransaction>
  implements CoverageRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) =>
      coverageTransaction(
        deploymentTransaction(base, postgresDeploymentStore(db, scope), guard),
        postgresCoverageStore(db, scope),
        guard,
      ),
    );
  }
}

export class PostgresDeploymentBaselineRepository
  extends DeploymentScopedRepository<BaselineTransaction>
  implements DeploymentRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) =>
      withDeploymentBaseline(
        deploymentTransaction(base, postgresDeploymentStore(db, scope), guard),
        postgresDeploymentBaselineStore(db, scope),
        guard,
      ),
    );
  }
}

export class PostgresDeploymentRuntimeRepository
  extends DeploymentScopedRepository<CoverageTransaction & StuckDeploymentTransaction>
  implements CoverageRepository, StuckDeploymentRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, (base, db, guard, scope) => {
      const paging = pagingTransaction(base, postgresPagingStore(db, scope, repos), guard);
      const coverage = coverageTransaction(
        deploymentTransaction(paging, postgresDeploymentStore(db, scope), guard),
        postgresCoverageStore(db, scope),
        guard,
      );
      return withDeploymentTimeout({ ...paging, ...coverage }, guard);
    });
  }
}

export class PostgresDeploymentWatchRepository
  extends DeploymentScopedRepository<DeploymentWatchTransaction & PagingTransaction>
  implements DeploymentWatchRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, (base, db, guard, scope) =>
      buildDeploymentWatchBase(base, db, guard, scope, repos).watch,
    );
  }
}

export class PostgresWatchCadenceRepository
  extends DeploymentScopedRepository<WatchCadenceTransaction>
  implements WatchCadenceRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, (base, db, guard, scope) =>
      withWatchCadence(
        buildDeploymentWatchBase(base, db, guard, scope, repos).watch,
        probeTransaction(
          signalTransaction(base, postgresSignalStore(db, scope), guard),
          postgresProbeStore(db, scope),
          guard,
        ),
        postgresWatchCadenceStore(db, scope),
        guard,
      ),
    );
  }
}

type WatchRuntimeTx = CoverageTransaction &
  StuckDeploymentTransaction &
  WatchRuntimeTransaction &
  WatchCadenceTransaction;

export class PostgresDeploymentWatchRuntimeRepository
  extends DeploymentScopedRepository<WatchRuntimeTx>
  implements
    CoverageRepository,
    StuckDeploymentRepository,
    WatchRuntimeRepository,
    WatchCadenceRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, (base, db, guard, scope) => {
      // Keep signal/detection token ports separate from deployment token methods.
      const paging = pagingTransaction(base, postgresPagingStore(db, scope, repos), guard);
      const { signals, detection } = buildDetectionTx(
        base,
        db,
        guard,
        scope,
        repos,
        paging,
      );
      const coverage = coverageTransaction(
        deploymentTransaction(paging, postgresDeploymentStore(db, scope), guard),
        postgresCoverageStore(db, scope),
        guard,
      );
      const watch = withDeploymentWatches(
        withDeploymentBaseline({ ...paging, ...coverage }, postgresDeploymentBaselineStore(db, scope), guard),
        postgresDeploymentWatchStore(db, scope, repos),
        guard,
      );
      const cadence = withWatchCadence(
        withDeploymentTimeout(withDeploymentWatchJobs(watch, guard), guard),
        probeTransaction(signals, postgresProbeStore(db, scope), guard),
        postgresWatchCadenceStore(db, scope),
        guard,
      );
      return {
        ...cadence,
        watchIncidents: watchIncidentCorrelation(detection, guard),
        watchEvidence: {
          read: (entry, record, baseline) =>
            guard.operation(async () => {
              const projection = await readPostgresWatchEvidence(db, scope, entry, record, baseline);
              const overlaps = await readPostgresWatchOverlaps(db, scope, record, projection.capturedAt);
              return { ...evaluateWatchProjection(entry, record, baseline, projection), ...overlaps };
            }),
        },
      };
    });
  }
}

export class PostgresInvestigationSettingsRepository
  extends ScopedRepository<InvestigationSettingsTransaction>
  implements InvestigationSettingsRepository
{
  constructor(pool: Pool, repos = new RepositoryConnections()) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      investigationSettingsTransaction(
        base,
        postgresInvestigationSettingsStore(db, scope, repos),
        guard,
      ),
    );
  }
}

export class PostgresReplayCoverageRepository implements ReplayCoverageRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  snapshot(scope: WorkspaceId, raw: ReplayCoverageQuery) {
    const query = replayCoverageQuerySchema.parse(raw);
    return this.foundation.withConnection(
      scope,
      async (_base, connection) => {
        const result = await connection.query(coverageSql(query.kind), [
          scope,
          query.id,
          query.startAt,
          query.endAt,
        ]);
        if (!result.rows[0]) throw new PersistenceError("not_found");
        return replayCoverageSnapshotSchema.parse(result.rows[0].snapshot);
      },
      boundedScope,
    );
  }
}

export class PostgresRetentionPolicyRepository
  extends ScopedRepository<RetentionPolicyTransaction>
  implements RetentionPolicyRepository
{
  constructor(pool: Pool) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      retentionPolicyTransaction(
        base,
        {
          get: async () => {
            const row = (
              await db.query<{ days: number; maxBytes: string; version: string; updatedAt: Date }>(
                'SELECT days,max_bytes AS "maxBytes",version,updated_at AS "updatedAt" FROM escalator_retention_policy WHERE workspace_id=$1',
                [scope],
              )
            ).rows[0];
            return row
              ? replayRetentionPolicySchema.parse({
                  workspaceId: scope,
                  days: row.days,
                  maxBytes: Number(row.maxBytes),
                  version: Number(row.version),
                  updatedAt: row.updatedAt.toISOString(),
                })
              : undefined;
          },
          put: async (policy, expected) => {
            const locked = await db.query(
              "SELECT workspace_id FROM escalator_replay_usage WHERE workspace_id=$1 FOR UPDATE",
              [scope],
            );
            if (locked.rowCount !== 1) throw new Error("Replay accounting row unavailable");
            const values = [scope, policy.days, BigInt(policy.maxBytes), BigInt(policy.version), policy.updatedAt];
            const result =
              expected === null
                ? await db.query(
                    "INSERT INTO escalator_retention_policy(workspace_id,days,max_bytes,version,updated_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id) DO NOTHING",
                    values,
                  )
                : await db.query(
                    "UPDATE escalator_retention_policy SET days=$2,max_bytes=$3,version=$4,updated_at=$5 WHERE workspace_id=$1 AND version=$6",
                    [...values, BigInt(expected)],
                  );
            return result.rowCount === 1;
          },
        },
        guard,
      ),
    );
  }
}

export class PostgresRuleLabelRepository
  extends ScopedRepository<IncidentLabelTransaction>
  implements IncidentLabelRepository
{
  constructor(pool: Pool) {
    super(pool, boundedScope, (base, db, guard, scope) =>
      withIncidentLabels(base, postgresRuleLabelStore(db, scope), guard, randomUUID),
    );
  }
}

export class PostgresRuleResultsRepository
  extends BoundedRuleRepository<RuleResultsTransaction>
  implements RuleResultsRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) =>
      withRuleResults(base, postgresRuleResultsStore(db, scope), guard),
    );
  }
}

export class PostgresRuleCatalogReadRepository
  extends BoundedRuleRepository<RuleCatalogReadTransaction>
  implements RuleCatalogReadRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) =>
      withRuleCatalogRead(base, postgresRuleCatalogReadStore(db, scope), guard),
    );
  }
}

export class PostgresRuleHistoryRepository implements RuleHistoryRepository {
  constructor(private readonly pool: Pool) {}
  snapshot(scope: WorkspaceId, raw: RuleHistoryQuery) {
    const query = ruleHistoryQuerySchema.parse(raw);
    return investigationTransaction(this.pool, scope, async (db) => {
      const result = await db.query(ruleHistorySql(query.kind), [
        scope,
        query.streamId,
        query.serviceId,
        query.environmentId,
        query.startAt,
        query.endAt,
        query.visibleAt,
      ]);
      if (!result.rows[0]) throw new PersistenceError("not_found");
      return ruleHistorySnapshotSchema.parse(result.rows[0].snapshot);
    });
  }
}

export class PostgresRuleReplayRepository
  extends BoundedRuleRepository<RuleReplayCaptureTransaction & RuleBacktestTransaction>
  implements RuleReplayRepository, RuleReplayCaptureRepository, RuleBacktestRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) =>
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
  }
}

export class PostgresRuleCatalogRepository
  extends BoundedRuleRepository<RuleCatalogTransaction>
  implements RuleCatalogRepository
{
  constructor(pool: Pool) {
    super(pool, (base, db, guard, scope) => {
      const authorized = {
        ...base,
        responders: {
          ...base.responders,
          get: (id: Parameters<typeof base.responders.get>[0]) =>
            guard.operation(async () => {
              const rows = await db.query(
                "SELECT id FROM escalator_responder WHERE workspace_id=$1 AND id=$2 FOR SHARE",
                [scope, id],
              );
              return rows.rowCount === 1 ? base.responders.get(id) : undefined;
            }),
          getMany: (ids: readonly Parameters<typeof base.responders.get>[0][]) =>
            guard.operation(async () => {
              const unique = [...new Set(ids)].sort();
              if (!unique.length) return new Map();
              await db.query(
                "SELECT id FROM escalator_responder WHERE workspace_id=$1 AND id = ANY($2::text[]) ORDER BY id FOR SHARE",
                [scope, unique],
              );
              if (base.responders.getMany)
                return base.responders.getMany(unique);
              const found = new Map();
              for (const id of unique) {
                const responder = await base.responders.get(id);
                if (responder) found.set(id, responder);
              }
              return found;
            }),
        },
      };
      const policy = postgresRulePolicyStore(db, scope, true);
      return withRuleCatalog(
        authorized,
        postgresRuleCatalogStore(db, scope, {
          lockDefinition: (version) => policy.lock({ version }),
          evidence: postgresRuleReviewEvidence(db, scope, authorized),
        }),
        guard,
      );
    });
  }
}

export class PostgresRuleLiveRepository
  extends BoundedRuleRepository<RuleLiveTransaction>
  implements RuleLiveRepository
{
  constructor(
    pool: Pool,
    policy: (db: PoolClient, scope: WorkspaceId) => PostgresRulePolicyStore,
    repos = new RepositoryConnections(),
  ) {
    super(pool, (base, db, guard, scope) =>
      withLiveRules(
        buildDetectionTx(base, db, guard, scope, repos).detection,
        postgresRuleLiveStore(db, scope, policy(db, scope)),
        guard,
      ),
    );
  }
}

export class PostgresRuleProposalRepository implements RuleProposalRepository {
  constructor(private readonly pool: Pool) {}
  transaction<T>(scope: WorkspaceId, work: (tx: RuleProposalTransaction) => Promise<T>): Promise<T> {
    return this.withConnection(scope, (tx) => work(tx));
  }
  withConnection<T>(scope: WorkspaceId, work: (tx: RuleProposalTransaction, db: PoolClient) => Promise<T>): Promise<T> {
    const fence = new RuleProposalLeaseFence();
    return withBoundedRulePool(
      this.pool,
      (bounded) =>
        new PostgresFoundationRepository(bounded).withConnection(
          scope,
          async (base, db, guard) => {
            const proposal = postgresRuleProposalStore(db, scope, base.work, fence);
            const evaluation = postgresProposalWorkFence(db, scope, base.work, fence, guard);
            const tx = withRuleProposals(
              withRuleBacktests(
                withRuleReplayCapture(
                  withRuleReplay({ ...base, work: evaluation.writer }, postgresRuleReplayStore(db, scope), guard),
                  postgresRuleReplayCaptureStore(db, scope),
                  guard,
                ),
                postgresRuleBacktestStore(db, scope),
                guard,
              ),
              proposal.store,
              guard,
            );
            const result = await work(tx, db);
            await proposal.assertClaimLive();
            await evaluation.assertLive();
            return result;
          },
          boundedScope,
        ),
      10000,
      () => performance.now(),
      () => fence.assertLive(),
    );
  }
}
