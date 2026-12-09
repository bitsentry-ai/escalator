import { RetentionModule } from "../retention/retention.module.js";
import { StandaloneRetentionResources } from "../retention/resources.js";
import {
  DiagnosticsUseCases,
  FaultRecorder,
  HealthDeployment,
  OperationalHealthHttp,
  ReportSharingStatus,
} from "@bitsentry-escalator/features/application";
import { parseRelease } from "@bitsentry-escalator/features/contracts";
import { PublicHttpsChannelTransport } from "@bitsentry-escalator/features/channels";
import {
  DiagnosticsModule,
  reportSharing,
  sharedFaults,
} from "../../platform/diagnostics/faults.js";
import { sharingDestination } from "../../platform/diagnostics/sharing-destination.js";
import { ReportSharingLoop } from "../../platform/diagnostics/report-sharing.loop.js";
import { PostgresReportSharingStore } from "../../platform/database/postgres-report-sharing.store.js";
import { PostgresDiagnosticsReader } from "../../platform/database/postgres-diagnostics.reader.js";
import { standaloneAdapterCompatibility } from "../../platform/database/compatibility.js";
import { OperationalHealthController } from "../../platform/health/health.controller.js";
import { MetricsModule } from "../metrics/metrics.module.js";
import { MetricDeployment } from "@bitsentry-escalator/features/application";
import { ProbesModule } from "../probes/probes.module.js";
import { ProbeDeployment } from "@bitsentry-escalator/features/application";
import { randomUUID } from "node:crypto";
import {
  ConfigurationUseCases,
  IncidentUseCases,
} from "@bitsentry-escalator/features/application";
import { PostgresConfigurationRepository } from "../../platform/database/configuration.repository.js";
import {
  AcknowledgementHttp,
  PageAcknowledgements,
} from "@bitsentry-escalator/features/application";
import { PostgresPagingRepository } from "../../platform/database/paging.repository.js";
import { EscalatorAcknowledgementController } from "../../platform/http/ack/ack.controller.js";
import { ConsoleLogger, Module } from "@nestjs/common";
import {
  DatabaseModule,
  StandaloneDatabase,
} from "../../platform/database/database.module.js";
import { SecretKeysModule } from "../../platform/secrets/secrets.module.js";
import { SecretKeyRing } from "../../platform/secrets/keyring.js";
import { PostgresJobsRuntime } from "../../platform/jobs/postgres-jobs.runtime.js";
import { standalonePagingRuntime } from "./runtime.js";
@Module({
  imports: [
    DatabaseModule,
    SecretKeysModule,
    ProbesModule,
    MetricsModule,
    RetentionModule,
    DiagnosticsModule,
  ],
  controllers: [
    EscalatorAcknowledgementController,
    OperationalHealthController,
  ],
  exports: [
    IncidentUseCases,
    ConfigurationUseCases,
    DiagnosticsUseCases,
    ReportSharingStatus,
  ],
  providers: [
    {
      provide: HealthDeployment,
      useFactory: () => HealthDeployment.fromJSON(process.env.ESCALATOR_HEALTH),
    },
    {
      provide: OperationalHealthHttp,
      inject: [StandaloneDatabase, PostgresJobsRuntime, HealthDeployment],
      useFactory: (
        db: StandaloneDatabase,
        runtime: PostgresJobsRuntime,
        deployment: HealthDeployment,
      ) =>
        new OperationalHealthHttp((scope) =>
          scope === db.workspaceId
            ? { deployment, health: runtime.health }
            : undefined,
        ),
    },
    {
      provide: DiagnosticsUseCases,
      inject: [StandaloneDatabase, PostgresJobsRuntime, FaultRecorder],
      useFactory: (
        db: StandaloneDatabase,
        runtime: PostgresJobsRuntime,
        faults: FaultRecorder,
      ) =>
        new DiagnosticsUseCases(
          new PostgresDiagnosticsReader(db.pool),
          runtime.health,
          faults,
          {
            release: parseRelease(process.env.ESCALATOR_RELEASE),
            contractVersion: standaloneAdapterCompatibility.contractVersion,
          },
        ),
    },
    {
      provide: ReportSharingStatus,
      inject: [StandaloneDatabase],
      useFactory: (db: StandaloneDatabase) =>
        new ReportSharingStatus(
          reportSharing,
          new PostgresReportSharingStore(db.pool),
        ),
    },
    {
      provide: ReportSharingLoop,
      inject: [StandaloneDatabase, DiagnosticsUseCases],
      useFactory: (
        db: StandaloneDatabase,
        diagnostics: DiagnosticsUseCases,
      ) => {
        const logger = new ConsoleLogger("EscalatorReportSharing");
        return new ReportSharingLoop({
          sharing: reportSharing,
          destination: sharingDestination,
          store: new PostgresReportSharingStore(db.pool),
          transport: new PublicHttpsChannelTransport(),
          report: () => diagnostics.sharedReport(db.workspaceId),
          faults: sharedFaults,
          log: (message) => logger.log(message),
          warn: (message) => logger.warn(message),
        });
      },
    },
    {
      provide: ConfigurationUseCases,
      inject: [StandaloneDatabase],
      useFactory: (db: StandaloneDatabase) =>
        new ConfigurationUseCases(
          new PostgresConfigurationRepository(
            db.pool,
            db.repositoryConnections,
          ),
          randomUUID,
        ),
    },
    {
      provide: IncidentUseCases,
      inject: [StandaloneDatabase],
      useFactory: (db: StandaloneDatabase) =>
        new IncidentUseCases(
          new PostgresConfigurationRepository(
            db.pool,
            db.repositoryConnections,
          ),
          randomUUID,
        ),
    },
    {
      provide: AcknowledgementHttp,
      inject: [StandaloneDatabase],
      useFactory: (db: StandaloneDatabase) =>
        new AcknowledgementHttp(
          new PageAcknowledgements(
            new PostgresPagingRepository(db.pool, db.repositoryConnections),
          ),
          (scope) => scope === db.workspaceId,
        ),
    },
    {
      provide: PostgresJobsRuntime,
      inject: [
        StandaloneDatabase,
        SecretKeyRing,
        StandaloneRetentionResources,
        ProbeDeployment,
        MetricDeployment,
        HealthDeployment,
        FaultRecorder,
      ],
      useFactory: (
        db: StandaloneDatabase,
        keys: SecretKeyRing,
        retention: StandaloneRetentionResources,
        deployment: ProbeDeployment,
        metrics: MetricDeployment,
        health: HealthDeployment,
        faults: FaultRecorder,
      ) =>
        standalonePagingRuntime(
          db.pool,
          db.workspaceId,
          keys,
          process.env.ESCALATOR_PUBLIC_URL ?? "",
          (loop, error) => faults.record("loop.failed", { loop }, error),
          retention,
          deployment,
          metrics,
          health,
          db.repositoryConnections,
          (fault) => faults.observeWork(fault),
        ).runtime,
    },
  ],
})
export class PagingModule {}
