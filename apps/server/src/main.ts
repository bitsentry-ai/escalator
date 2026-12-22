import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import express, { type Express } from "express";
import session from "express-session";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import {
  AcknowledgementHttp,
  CaptureRuleReplay,
  ConfigurationUseCases,
  DEPLOYMENT_MAX_BYTES,
  DeploymentAccess,
  DeploymentCommands,
  DeploymentHttp,
  DeploymentManagement,
  DeploymentPreflight,
  DeploymentQueries,
  DeploymentWatchHttp,
  DeploymentWatchReader,
  DetectionManagement,
  DiagnosticsUseCases,
  HEARTBEAT_MAX_BYTES,
  HealthDeployment,
  HeartbeatHttp,
  HeartbeatManagement,
  IncidentLabelManagement,
  IncidentUseCases,
  InvestigationReports,
  InvestigationSettingsUseCases,
  MetricDeployment,
  MetricManagement,
  PageAcknowledgements,
  ProbeDeployment,
  ProbeManagement,
  ProviderHttp,
  ProviderIntake,
  ReplayCoverageReader,
  ReportSharingStatus,
  RetentionManagement,
  RetentionPolicyManagement,
  ReviewRuleActivation,
  RuleCatalogQueries,
  RuleDrafts,
  RuleManagement,
  RuleProposalGeneration,
  RuleResultsQueries,
  ServiceUseCases,
  SignalHttp,
  SignalManagement,
  type CoverageTransaction,
  type DeploymentWatchTransaction,
} from "@bitsentry-escalator/features/application";
import { parseRelease } from "@bitsentry-escalator/features/contracts";
import { PublicHttpsChannelTransport } from "@bitsentry-escalator/features/channels";
import { StandaloneDatabase } from "./platform/database/database.module.js";
import { PostgresFoundationRepository } from "./platform/database/foundation.repository.js";
import { PostgresDiagnosticsReader } from "./platform/database/postgres-diagnostics.reader.js";
import { PostgresInvestigationReportRepository } from "./platform/database/postgres-investigation-report.repository.js";
import { PostgresReportSharingStore } from "./platform/database/postgres-report-sharing.store.js";
import { PostgresInvestigationSourceCatalog } from "./platform/database/investigation-source-catalog.repository.js";
import {
  PostgresConfigurationRepository,
  PostgresDeploymentWatchRuntimeRepository,
  PostgresDetectionRepository,
  PostgresHeartbeatRepository,
  PostgresInvestigationSettingsRepository,
  PostgresMetricsRepository,
  PostgresPagingRepository,
  PostgresProbeRepository,
  PostgresReplayCoverageRepository,
  PostgresRetentionPolicyRepository,
  PostgresRuleCatalogReadRepository,
  PostgresRuleCatalogRepository,
  PostgresRuleLabelRepository,
  PostgresRuleProposalRepository,
  PostgresRuleReplayRepository,
  PostgresRuleResultsRepository,
  PostgresSignalRepository,
} from "./platform/database/repositories.js";
import { standaloneAdapterCompatibility } from "./platform/database/scoped.js";
import { loadSecretKeys } from "./platform/secrets/keyring.js";
import { PostgresSecretWriter } from "./platform/secrets/postgres-secret.writer.js";
import { PostgresSourceVerificationSecrets } from "./platform/secrets/source-verification.store.js";
import { PostgresAccountSecurity } from "./platform/auth/account-security.repository.js";
import { LocalAuthService } from "./platform/auth/auth.service.js";
import { PostgresSessionStore } from "./platform/auth/session-store.js";
import {
  cookieOriginGuard,
  sessionOptions,
} from "./platform/auth/session-security.js";
import {
  processFaults,
  reportSharing,
  sharedFaults,
} from "./platform/diagnostics/faults.js";
import { sharingDestination } from "./platform/diagnostics/sharing-destination.js";
import { ReportSharingLoop } from "./platform/diagnostics/report-sharing.loop.js";
import {
  createOperationalHealthHttp,
  OperationalHealthController,
} from "./platform/health/health.controller.js";
import { EscalatorAcknowledgementController } from "./platform/http/ack/ack.controller.js";
import { signalBodyParser } from "./platform/http/ingest/body-parser.js";
import { SignalIngestController } from "./platform/http/ingest/ingest.controller.js";
import { ProviderIngestController } from "./platform/http/ingest/provider.controller.js";
import {
  mountHttpRoutes,
  type HttpControllers,
  type HttpRouteErrorReporter,
} from "./platform/http/routes.js";
import { appRouter } from "./platform/trpc/router.js";
import { requestFaultReporter } from "./platform/trpc/request-faults.js";
import { HeartbeatIngestController } from "./features/heartbeats/heartbeat.controller.js";
import { DeploymentController } from "./features/deploy/deploy.controller.js";
import { DeploymentWatchController } from "./features/deploy/watch.controller.js";
import { StandaloneRetentionResources } from "./features/retention/resources.js";
import { standalonePagingRuntime } from "./features/paging/runtime.js";
import { StandaloneInvestigationDeployment } from "./features/escalator/investigation/deployment.js";
import { StandaloneInvestigationRuntime } from "./features/escalator/investigation/runtime.js";
import { StandaloneRuleProposalRuntime } from "./features/escalator/rules/runtime.js";

export interface StandaloneLifecycle {
  bootstraps: readonly { onApplicationBootstrap(): void }[];
  destroys: readonly { onModuleDestroy(): Promise<void> }[];
  shutdowns: readonly { onApplicationShutdown(): Promise<void> }[];
}

export interface StandaloneApp {
  readonly express: Express;
  listen(port: number, host?: string): Promise<Server>;
  close(): Promise<void>;
}

const defaultRouteError: HttpRouteErrorReporter = (error, route) => {
  processFaults.record("request.failed", { procedure: route }, error);
};

export function createStandaloneAppHost(
  app: Express,
  controllers: HttpControllers,
  lifecycle: StandaloneLifecycle,
  onError: HttpRouteErrorReporter = defaultRouteError,
): StandaloneApp {
  let routesMounted = false;
  let started = false;
  let closing: Promise<void> | undefined;
  let server: Server | undefined;
  let activeSignal: NodeJS.Signals | undefined;
  let signalHandlers: { signal: NodeJS.Signals; fn: () => void }[] = [];

  const removeSignals = () => {
    for (const { signal, fn } of signalHandlers) process.off(signal, fn);
    signalHandlers = [];
  };

  const close = () => {
    closing ??= (async () => {
      let firstError: unknown;
      let hasError = false;
      const run = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (error) {
          if (!hasError) {
            firstError = error;
            hasError = true;
          }
        }
      };
      try {
        for (const item of lifecycle.destroys)
          await run(() => item.onModuleDestroy());
        if (server) {
          const active = server;
          server = undefined;
          await run(
            () =>
              new Promise<void>((resolve, reject) =>
                active.close((error) => (error ? reject(error) : resolve())),
              ),
          );
        }
        for (const item of lifecycle.shutdowns)
          await run(() => item.onApplicationShutdown());
      } finally {
        removeSignals();
      }
      if (hasError) throw firstError;
    })();
    return closing;
  };

  const onSignal = (signal: NodeJS.Signals) => {
    if (activeSignal) return;
    activeSignal = signal;
    void close()
      .catch((error) => {
        onError(error, "http.shutdown");
      })
      .finally(() => process.kill(process.pid, signal));
  };

  const installSignals = () => {
    if (signalHandlers.length) return;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const fn = () => onSignal(signal);
      signalHandlers.push({ signal, fn });
      process.on(signal, fn);
    }
  };

  return {
    express: app,
    async listen(port: number, host?: string): Promise<Server> {
      if (closing) throw new Error("Host is closed");
      if (server) throw new Error("Host is already listening");
      if (!routesMounted) {
        mountHttpRoutes(app, controllers, onError);
        routesMounted = true;
      }
      const bound = await new Promise<Server>((resolve, reject) => {
        const listener =
          host === undefined ? app.listen(port) : app.listen(port, host);
        const onBindError = (error: Error) => {
          listener.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          listener.off("error", onBindError);
          resolve(listener);
        };
        listener.once("error", onBindError);
        listener.once("listening", onListening);
      });
      server = bound;
      installSignals();
      if (!started) {
        started = true;
        try {
          for (const item of lifecycle.bootstraps)
            item.onApplicationBootstrap();
        } catch (error) {
          await close().catch(() => {});
          throw error;
        }
      }
      return bound;
    },
    close,
  };
}

function parsePublicOrigin(): { publicUrl: URL; proxyHops: number } {
  const publicUrl = new URL(process.env.ESCALATOR_PUBLIC_URL ?? "");
  if (
    publicUrl.username ||
    publicUrl.password ||
    publicUrl.pathname !== "/" ||
    publicUrl.search ||
    publicUrl.hash
  )
    throw new Error("ESCALATOR_PUBLIC_URL must contain only the public origin");
  const proxyHops = Number(process.env.ESCALATOR_TRUST_PROXY_HOPS ?? "0");
  if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 4)
    throw new Error("Invalid trusted proxy hop count");
  return { publicUrl, proxyHops };
}

/** Construction only: importing or calling this never starts a listener or background loop. */
export async function createApp(): Promise<StandaloneApp> {
  const { publicUrl, proxyHops } = parsePublicOrigin();
  const keys = loadSecretKeys(process.env);
  const db = new StandaloneDatabase();
  const created: { onApplicationShutdown(): Promise<void> }[] = [db];
  try {
    const retentionResources = new StandaloneRetentionResources(
      process.env.ESCALATOR_DATABASE_URL ?? "",
      () => console.error("EscalatorRetention: Maintenance database unavailable"),
    );
    created.unshift(retentionResources);
    const accounts = new PostgresAccountSecurity(db.pool, db.workspaceId, keys);
    const auth = await LocalAuthService.create(accounts, accounts);
    const probeDeployment = ProbeDeployment.fromJSON(
      process.env.ESCALATOR_PROBES,
    );
    const metricDeployment = MetricDeployment.fromJSON(
      process.env.ESCALATOR_METRICS,
    );
    const healthDeployment = HealthDeployment.fromJSON(
      process.env.ESCALATOR_HEALTH,
    );
    const investigationDeployment = StandaloneInvestigationDeployment.fromJSON(
      process.env.ESCALATOR_INVESTIGATION,
    );
    const isLocalScope = (scope: string) => scope === db.workspaceId;

    const signalRepo = new PostgresSignalRepository(db.pool);
    const deployRepo = new PostgresDeploymentWatchRuntimeRepository(
      db.pool,
      db.repositoryConnections,
    );
    const configRepo = new PostgresConfigurationRepository(
      db.pool,
      db.repositoryConnections,
    );
    const catalogRepo = new PostgresRuleCatalogRepository(db.pool);

    const services = new ServiceUseCases(
      new PostgresFoundationRepository(db.pool),
      randomUUID,
    );
    const labels = new IncidentLabelManagement(
      new PostgresRuleLabelRepository(db.pool),
    );
    const rules = new RuleManagement(
      new RuleCatalogQueries(new PostgresRuleCatalogReadRepository(db.pool)),
      new RuleDrafts(catalogRepo, randomUUID),
      new ReviewRuleActivation(catalogRepo, randomUUID),
      new CaptureRuleReplay(new PostgresRuleReplayRepository(db.pool), randomUUID),
      new RuleProposalGeneration(new PostgresRuleProposalRepository(db.pool)),
      new RuleResultsQueries(new PostgresRuleResultsRepository(db.pool)),
    );
    const signals = new SignalManagement(signalRepo, randomUUID);
    const detection = new DetectionManagement(
      new PostgresDetectionRepository(db.pool, db.repositoryConnections),
      randomUUID,
    );
    const probes = new ProbeManagement(
      new PostgresProbeRepository(db.pool),
      randomUUID,
      probeDeployment.policy,
      probeDeployment.limits,
    );
    const metrics = new MetricManagement(
      new PostgresMetricsRepository(db.pool),
      randomUUID,
      metricDeployment.policy,
      metricDeployment.limits,
    );
    const retention = new RetentionManagement(
      new RetentionPolicyManagement(
        new PostgresRetentionPolicyRepository(retentionResources.pool),
        randomUUID,
      ),
      new ReplayCoverageReader(
        new PostgresReplayCoverageRepository(retentionResources.pool),
      ),
      retentionResources.admission,
    );
    const heartbeats = new HeartbeatManagement(
      new PostgresHeartbeatRepository(db.pool),
      randomUUID,
    );
    const deployments = new DeploymentManagement(deployRepo, randomUUID);
    const deploymentQueries = new DeploymentQueries(deployRepo);
    const deploymentPreflight = new DeploymentPreflight(
      deployRepo,
      randomUUID,
      isLocalScope,
    );
    const incidents = new IncidentUseCases(configRepo, randomUUID);
    const configuration = new ConfigurationUseCases(configRepo, randomUUID);
    const investigationReports = new InvestigationReports(
      new PostgresInvestigationReportRepository(db.pool),
      () => (investigationDeployment.enabled ? "configured" : "disabled"),
    );
    const investigationSettings = new InvestigationSettingsUseCases(
      new PostgresInvestigationSettingsRepository(
        db.pool,
        db.repositoryConnections,
      ),
      randomUUID,
    );
    const investigationSourceCatalog = new PostgresInvestigationSourceCatalog(
      db.pool,
      db.repositoryConnections,
    );

    const jobsRuntime = standalonePagingRuntime(
      db.pool,
      db.workspaceId,
      keys,
      process.env.ESCALATOR_PUBLIC_URL ?? "",
      (loop, error) => processFaults.record("loop.failed", { loop }, error),
      retentionResources,
      probeDeployment,
      metricDeployment,
      healthDeployment,
      db.repositoryConnections,
      (fault) => processFaults.observeWork(fault),
    ).runtime;

    const diagnostics = new DiagnosticsUseCases(
      new PostgresDiagnosticsReader(db.pool),
      jobsRuntime.health,
      processFaults,
      {
        release: parseRelease(process.env.ESCALATOR_RELEASE),
        contractVersion: standaloneAdapterCompatibility.contractVersion,
      },
    );
    const sharing = new ReportSharingStatus(
      reportSharing,
      new PostgresReportSharingStore(db.pool),
    );
    const reportSharingLoop = new ReportSharingLoop({
      sharing: reportSharing,
      destination: sharingDestination,
      store: new PostgresReportSharingStore(db.pool),
      transport: new PublicHttpsChannelTransport(),
      report: () => diagnostics.sharedReport(db.workspaceId),
      faults: sharedFaults,
      log: (message) => console.log(`[EscalatorReportSharing] ${message}`),
      warn: (message) => console.warn(`[EscalatorReportSharing] ${message}`),
    });
    const investigationRuntime = new StandaloneInvestigationRuntime(
      process.env.ESCALATOR_DATABASE_URL ?? "",
      db.workspaceId,
      keys,
      investigationDeployment,
      () => processFaults.record("loop.failed", { loop: "investigation" }),
      db.repositoryConnections,
    );
    created.unshift(investigationRuntime);
    const ruleProposalRuntime = new StandaloneRuleProposalRuntime(
      process.env.ESCALATOR_DATABASE_URL ?? "",
      db.workspaceId,
      keys,
      investigationDeployment,
      () => processFaults.record("loop.failed", { loop: "rule_proposals" }),
    );
    created.unshift(ruleProposalRuntime);

    const deployCommands = new DeploymentCommands(
      new DeploymentAccess<CoverageTransaction>(deployRepo, isLocalScope),
      randomUUID,
      (context, input) => deploymentPreflight.requireForStart(context, input),
    );
    const controllers: HttpControllers = {
      health: new OperationalHealthController(
        createOperationalHealthHttp(
          db.workspaceId,
          jobsRuntime.health,
          healthDeployment,
        ),
        db,
      ),
      ingest: new SignalIngestController(
        new SignalHttp(signalRepo, isLocalScope),
      ),
      providerIngest: new ProviderIngestController(
        new ProviderHttp(
          new ProviderIntake(
            signalRepo,
            new PostgresSourceVerificationSecrets(db.pool, keys),
            isLocalScope,
            randomUUID,
          ),
        ),
      ),
      heartbeats: new HeartbeatIngestController(
        new HeartbeatHttp(
          new PostgresHeartbeatRepository(db.pool),
          isLocalScope,
        ),
      ),
      deployments: new DeploymentController(
        new DeploymentHttp({
          start: deployCommands.start.bind(deployCommands),
          finish: deployCommands.finish.bind(deployCommands),
          preflight: deploymentPreflight.preflight.bind(deploymentPreflight),
        }),
      ),
      deploymentWatch: new DeploymentWatchController(
        new DeploymentWatchHttp(
          new DeploymentWatchReader(
            new DeploymentAccess<DeploymentWatchTransaction>(
              deployRepo,
              isLocalScope,
            ),
          ),
        ),
      ),
      ack: new EscalatorAcknowledgementController(
        new AcknowledgementHttp(
          new PageAcknowledgements(
            new PostgresPagingRepository(db.pool, db.repositoryConnections),
          ),
          isLocalScope,
        ),
      ),
    };

    const secretWriter = new PostgresSecretWriter(db.pool, keys);
    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", proxyHops);
    app.use("/v1/deploys", signalBodyParser(DEPLOYMENT_MAX_BYTES));
    app.use("/v1/heartbeats", signalBodyParser(HEARTBEAT_MAX_BYTES));
    app.use("/v1/ingest", signalBodyParser());
    app.use("/trpc", (_req, res, next) => {
      res.locals.escalatorRoute = "http.trpc";
      next();
    });
    app.use(
      "/trpc",
      session(
        sessionOptions(
          publicUrl,
          keys.sessionSigningKeys(db.workspaceId),
          new PostgresSessionStore(db.pool, db.workspaceId),
        ),
      ),
    );
    app.use("/trpc", cookieOriginGuard(publicUrl.origin));
    app.use(
      "/trpc",
      createExpressMiddleware({
        router: appRouter,
        maxBodySize: 65536,
        onError: requestFaultReporter(processFaults),
        createContext: ({ req, res }) => ({
          req,
          res,
          auth,
          services,
          labels,
          rules,
          signals,
          detection,
          probes,
          metrics,
          retention,
          heartbeats,
          deployments,
          deploymentQueries,
          deploymentPreflight,
          incidents,
          configuration,
          investigationReports,
          investigationSettings,
          investigationSourceCatalog,
          diagnostics,
          sharing,
          secretWriter,
          workspaceId: db.workspaceId,
        }),
      }),
    );

    return createStandaloneAppHost(app, controllers, {
      bootstraps: [
        jobsRuntime,
        reportSharingLoop,
        investigationRuntime,
        ruleProposalRuntime,
      ],
      destroys: [jobsRuntime, reportSharingLoop],
      shutdowns: [
        investigationRuntime,
        ruleProposalRuntime,
        retentionResources,
        db,
      ],
    });
  } catch (error) {
    for (const resource of created)
      await resource.onApplicationShutdown().catch(() => {});
    throw error;
  }
}
