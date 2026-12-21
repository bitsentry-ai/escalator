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

function runScoped<Tx, T>(
  foundation: PostgresFoundationRepository,
  options: ScopeOptions | undefined,
  scope: WorkspaceId,
  build: TxBuilder<Tx>,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return foundation.withConnection(
    scope,
    (base, db, guard) => work(build(base, db, guard, scope)),
    options,
  );
}

function runBoundedRule<Tx, T>(
  pool: Pool,
  scope: WorkspaceId,
  build: TxBuilder<Tx>,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withBoundedRulePool(pool, (bounded) =>
    new PostgresFoundationRepository(bounded).withConnection(
      scope,
      (base, db, guard) => work(build(base, db, guard, scope)),
      boundedScope,
    ),
  );
}

const buildDetectionTx = (
  base: FoundationTransaction,
  db: PoolClient,
  guard: TransactionGuard,
  scope: WorkspaceId,
  repositories: RepositoryConnections,
) => {
  const configuration = configurationTransaction(
    pagingTransaction(base, postgresPagingStore(db, scope, repositories), guard),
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
  repositories: RepositoryConnections,
) => {
  const paging = pagingTransaction(
    base,
    postgresPagingStore(db, scope, repositories),
    guard,
  );
  const deployments = deploymentTransaction(
    paging,
    postgresDeploymentStore(db, scope),
    guard,
  );
  return {
    paging,
    deployments,
    watch: withDeploymentWatches(
      withDeploymentBaseline(
        { ...paging, ...deployments },
        postgresDeploymentBaselineStore(db, scope),
        guard,
      ),
      postgresDeploymentWatchStore(db, scope, repositories),
      guard,
    ),
  };
};

async function findDeploymentTokenContext(pool: Pool, hash: string) {
  deploymentTokenSchema.shape.tokenHash.parse(hash);
  return scopedTransaction(
    pool,
    "",
    { statementTimeout: "5s", compatibility: "none" },
    async (db) => {
      await db.query("SELECT set_config('app.deployment_token_hash',$1,true)", [
        hash,
      ]);
      const result = await db.query<{
        workspace_id: string;
        target_id: string;
        id: string;
      }>(
        "SELECT workspace_id,target_id,id FROM escalator_deploy_grant WHERE token_hash=$1",
        [hash],
      );
      const row = result.rows[0];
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

export class PostgresPagingRepository implements PagingRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: PagingTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      undefined,
      scope,
      (base, db, guard) =>
        pagingTransaction(
          base,
          postgresPagingStore(db, scope, this.repositoryConnections),
          guard,
        ),
      work,
    );
  }
}

export class PostgresConfigurationRepository implements ConfigurationRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: ConfigurationTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      undefined,
      scope,
      (base, db, guard) =>
        configurationTransaction(
          pagingTransaction(
            base,
            postgresPagingStore(db, scope, this.repositoryConnections),
            guard,
          ),
          postgresConfigurationStore(db, scope),
          guard,
        ),
      work,
    );
  }
}

export class PostgresSignalRepository implements SignalRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: SignalTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        signalTransaction(base, postgresSignalStore(db, scope), guard),
      work,
    );
  }
  async findTokenContext(hash: string) {
    signalTokenSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      { statementTimeout: "5s", lockTimeout: null, compatibility: "none" },
      async (db) => {
        await db.query("SELECT set_config('app.signal_token_hash', $1, true)", [
          hash,
        ]);
        const result = await db.query<{
          workspace_id: string;
          source_id: string;
          id: string;
        }>(
          "SELECT workspace_id,source_id,id FROM escalator_signal_token WHERE token_hash=$1",
          [hash],
        );
        const row = result.rows[0];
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

export class PostgresDetectionRepository implements DetectionRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: DetectionTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        buildDetectionTx(base, db, guard, scope, this.repositoryConnections)
          .detection,
      work,
    );
  }
}

export class PostgresProbeRepository implements ProbeRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: ProbeTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        probeTransaction(
          signalTransaction(base, postgresSignalStore(db, scope), guard),
          postgresProbeStore(db, scope),
          guard,
        ),
      work,
    );
  }
}

export class PostgresMetricsRepository implements MetricsRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: MetricsTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        metricsTransaction(
          signalTransaction(base, postgresSignalStore(db, scope), guard),
          postgresMetricsStore(db, scope),
          guard,
        ),
      work,
    );
  }
}

export class PostgresHeartbeatRepository implements HeartbeatRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: HeartbeatTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        heartbeatTransaction(
          signalTransaction(base, postgresSignalStore(db, scope), guard),
          postgresHeartbeatStore(db, scope),
          guard,
        ),
      work,
    );
  }
  async findGrantContext(hash: string) {
    heartbeatGrantSchema.shape.tokenHash.parse(hash);
    return scopedTransaction(
      this.pool,
      "",
      { statementTimeout: "5s", lockTimeout: null, compatibility: "none" },
      async (db) => {
        await db.query(
          "SELECT set_config('app.heartbeat_token_hash', $1, true)",
          [hash],
        );
        const result = await db.query<{
          workspace_id: string;
          probe_id: string;
        }>(
          "SELECT workspace_id,probe_id FROM escalator_heartbeat_grant WHERE token_hash=$1",
          [hash],
        );
        const row = result.rows[0];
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

export class PostgresDeploymentRepository implements DeploymentRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: DeploymentTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) =>
        deploymentTransaction(base, postgresDeploymentStore(db, scope), guard),
      work,
    );
  }
}

export class PostgresCoverageRepository implements CoverageRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: CoverageTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) =>
        coverageTransaction(
          deploymentTransaction(base, postgresDeploymentStore(db, scope), guard),
          postgresCoverageStore(db, scope),
          guard,
        ),
      run,
    );
  }
}

export class PostgresDeploymentBaselineRepository implements DeploymentRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(private readonly pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: BaselineTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) =>
        withDeploymentBaseline(
          deploymentTransaction(base, postgresDeploymentStore(db, scope), guard),
          postgresDeploymentBaselineStore(db, scope),
          guard,
        ),
      run,
    );
  }
}

export class PostgresDeploymentRuntimeRepository
  implements CoverageRepository, StuckDeploymentRepository
{
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    private readonly pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: CoverageTransaction & StuckDeploymentTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) => {
        const paging = pagingTransaction(
          base,
          postgresPagingStore(db, scope, this.repositoryConnections),
          guard,
        );
        const coverage = coverageTransaction(
          deploymentTransaction(
            paging,
            postgresDeploymentStore(db, scope),
            guard,
          ),
          postgresCoverageStore(db, scope),
          guard,
        );
        return withDeploymentTimeout({ ...paging, ...coverage }, guard);
      },
      run,
    );
  }
}

export class PostgresDeploymentWatchRepository implements DeploymentWatchRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    private readonly pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: DeploymentWatchTransaction & PagingTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) =>
        buildDeploymentWatchBase(
          base,
          db,
          guard,
          scope,
          this.repositoryConnections,
        ).watch,
      run,
    );
  }
}

export class PostgresWatchCadenceRepository implements WatchCadenceRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    private readonly pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: WatchCadenceTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) => {
        const { watch } = buildDeploymentWatchBase(
          base,
          db,
          guard,
          scope,
          this.repositoryConnections,
        );
        const probes = probeTransaction(
          signalTransaction(base, postgresSignalStore(db, scope), guard),
          postgresProbeStore(db, scope),
          guard,
        );
        return withWatchCadence(
          watch,
          probes,
          postgresWatchCadenceStore(db, scope),
          guard,
        );
      },
      run,
    );
  }
}

type WatchRuntimeTx = CoverageTransaction &
  StuckDeploymentTransaction &
  WatchRuntimeTransaction &
  WatchCadenceTransaction;

export class PostgresDeploymentWatchRuntimeRepository
  implements
    CoverageRepository,
    StuckDeploymentRepository,
    WatchRuntimeRepository,
    WatchCadenceRepository
{
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    private readonly pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  findTokenContext(hash: string) {
    return findDeploymentTokenContext(this.pool, hash);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: WatchRuntimeTx) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      deploymentScope,
      scope,
      (base, db, guard) => {
        const paging = pagingTransaction(
          base,
          postgresPagingStore(db, scope, this.repositoryConnections),
          guard,
        );
        const configuration = configurationTransaction(
          paging,
          postgresConfigurationStore(db, scope),
          guard,
        );
        const signals = signalTransaction(
          base,
          postgresSignalStore(db, scope),
          guard,
        );
        const detection = detectionTransaction(
          { ...configuration, ...signals },
          postgresDetectionStore(db, scope),
          guard,
        );
        const coverage = coverageTransaction(
          deploymentTransaction(
            paging,
            postgresDeploymentStore(db, scope),
            guard,
          ),
          postgresCoverageStore(db, scope),
          guard,
        );
        const watch = withDeploymentWatches(
          withDeploymentBaseline(
            { ...paging, ...coverage },
            postgresDeploymentBaselineStore(db, scope),
            guard,
          ),
          postgresDeploymentWatchStore(db, scope, this.repositoryConnections),
          guard,
        );
        const durable = withDeploymentTimeout(
          withDeploymentWatchJobs(watch, guard),
          guard,
        );
        const probes = probeTransaction(
          signals,
          postgresProbeStore(db, scope),
          guard,
        );
        const cadence = withWatchCadence(
          durable,
          probes,
          postgresWatchCadenceStore(db, scope),
          guard,
        );
        return {
          ...cadence,
          watchIncidents: watchIncidentCorrelation(detection, guard),
          watchEvidence: {
            read: (entry, record, baseline) =>
              guard.operation(async () => {
                const projection = await readPostgresWatchEvidence(
                  db,
                  scope,
                  entry,
                  record,
                  baseline,
                );
                const overlaps = await readPostgresWatchOverlaps(
                  db,
                  scope,
                  record,
                  projection.capturedAt,
                );
                return {
                  ...evaluateWatchProjection(
                    entry,
                    record,
                    baseline,
                    projection,
                  ),
                  ...overlaps,
                };
              }),
          },
        };
      },
      run,
    );
  }
}

export class PostgresInvestigationSettingsRepository implements InvestigationSettingsRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(
    pool: Pool,
    private readonly repositoryConnections = new RepositoryConnections(),
  ) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: InvestigationSettingsTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        investigationSettingsTransaction(
          base,
          postgresInvestigationSettingsStore(
            db,
            scope,
            this.repositoryConnections,
          ),
          guard,
        ),
      work,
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

export class PostgresRetentionPolicyRepository implements RetentionPolicyRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RetentionPolicyTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        retentionPolicyTransaction(
          base,
          {
            get: async () => {
              const { rows } = await db.query<{
                days: number;
                maxBytes: string;
                version: string;
                updatedAt: Date;
              }>(
                'SELECT days,max_bytes AS "maxBytes",version,updated_at AS "updatedAt" FROM escalator_retention_policy WHERE workspace_id=$1',
                [scope],
              );
              const row = rows[0];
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
              if (locked.rowCount !== 1)
                throw new Error("Replay accounting row unavailable");
              const values = [
                scope,
                policy.days,
                BigInt(policy.maxBytes),
                BigInt(policy.version),
                policy.updatedAt,
              ];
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
      work,
    );
  }
}

export class PostgresRuleLabelRepository implements IncidentLabelRepository {
  private readonly foundation: PostgresFoundationRepository;
  constructor(pool: Pool) {
    this.foundation = new PostgresFoundationRepository(pool);
  }
  transaction<T>(
    scope: WorkspaceId,
    run: (tx: IncidentLabelTransaction) => Promise<T>,
  ): Promise<T> {
    return runScoped(
      this.foundation,
      boundedScope,
      scope,
      (base, db, guard) =>
        withIncidentLabels(
          base,
          postgresRuleLabelStore(db, scope),
          guard,
          randomUUID,
        ),
      run,
    );
  }
}

export class PostgresRuleResultsRepository implements RuleResultsRepository {
  constructor(private readonly pool: Pool) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RuleResultsTransaction) => Promise<T>,
  ): Promise<T> {
    return runBoundedRule(
      this.pool,
      scope,
      (base, db, guard) =>
        withRuleResults(base, postgresRuleResultsStore(db, scope), guard),
      work,
    );
  }
}

export class PostgresRuleCatalogReadRepository implements RuleCatalogReadRepository {
  constructor(private readonly pool: Pool) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RuleCatalogReadTransaction) => Promise<T>,
  ): Promise<T> {
    return runBoundedRule(
      this.pool,
      scope,
      (base, db, guard) =>
        withRuleCatalogRead(
          base,
          postgresRuleCatalogReadStore(db, scope),
          guard,
        ),
      work,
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
    return runBoundedRule(
      this.pool,
      scope,
      (base, db, guard) =>
        withRuleBacktests(
          withRuleReplayCapture(
            withRuleReplay(base, postgresRuleReplayStore(db, scope), guard),
            postgresRuleReplayCaptureStore(db, scope),
            guard,
          ),
          postgresRuleBacktestStore(db, scope),
          guard,
        ),
      work,
    );
  }
}

export class PostgresRuleCatalogRepository implements RuleCatalogRepository {
  constructor(private readonly pool: Pool) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RuleCatalogTransaction) => Promise<T>,
  ): Promise<T> {
    return runBoundedRule(
      this.pool,
      scope,
      (base, db, guard) => {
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
                return rows.rowCount === 1
                  ? base.responders.get(id)
                  : undefined;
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
      },
      work,
    );
  }
}

export class PostgresRuleLiveRepository implements RuleLiveRepository {
  constructor(
    private readonly pool: Pool,
    private readonly policy: (
      db: PoolClient,
      scope: WorkspaceId,
    ) => PostgresRulePolicyStore,
    private readonly repositories = new RepositoryConnections(),
  ) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RuleLiveTransaction) => Promise<T>,
  ): Promise<T> {
    return runBoundedRule(
      this.pool,
      scope,
      (base, db, guard) =>
        withLiveRules(
          buildDetectionTx(base, db, guard, scope, this.repositories).detection,
          postgresRuleLiveStore(db, scope, this.policy(db, scope)),
          guard,
        ),
      work,
    );
  }
}

export class PostgresRuleProposalRepository implements RuleProposalRepository {
  constructor(private readonly pool: Pool) {}
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: RuleProposalTransaction) => Promise<T>,
  ): Promise<T> {
    return this.withConnection(scope, (tx) => work(tx));
  }
  withConnection<T>(
    scope: WorkspaceId,
    work: (tx: RuleProposalTransaction, db: PoolClient) => Promise<T>,
  ): Promise<T> {
    const fence = new RuleProposalLeaseFence();
    return withBoundedRulePool(
      this.pool,
      (bounded) =>
        new PostgresFoundationRepository(bounded).withConnection(
          scope,
          async (base, db, guard) => {
            const proposal = postgresRuleProposalStore(
              db,
              scope,
              base.work,
              fence,
            );
            const evaluation = postgresProposalWorkFence(
              db,
              scope,
              base.work,
              fence,
              guard,
            );
            const tx = withRuleProposals(
              withRuleBacktests(
                withRuleReplayCapture(
                  withRuleReplay(
                    { ...base, work: evaluation.writer },
                    postgresRuleReplayStore(db, scope),
                    guard,
                  ),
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
