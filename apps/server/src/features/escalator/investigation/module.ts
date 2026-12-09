import { StandaloneRuleProposalRuntime } from "../rules/runtime.js";
import { InvestigationReports } from "@bitsentry-escalator/features/application";
import { PostgresInvestigationReportRepository } from "../../../platform/database/postgres-investigation-report.repository.js";
import { Module } from "@nestjs/common";
import { FaultRecorder } from "@bitsentry-escalator/features/application";
import { DiagnosticsModule } from "../../../platform/diagnostics/faults.js";
import {
  DatabaseModule,
  StandaloneDatabase,
} from "../../../platform/database/database.module.js";
import { SecretKeysModule } from "../../../platform/secrets/secrets.module.js";
import { SecretKeyRing } from "../../../platform/secrets/keyring.js";
import { StandaloneInvestigationDeployment } from "./deployment.js";
import { StandaloneInvestigationRuntime } from "./runtime.js";
@Module({
  imports: [DatabaseModule, SecretKeysModule, DiagnosticsModule],
  exports: [InvestigationReports],
  providers: [
    {
      provide: StandaloneRuleProposalRuntime,
      inject: [
        StandaloneDatabase,
        SecretKeyRing,
        StandaloneInvestigationDeployment,
        FaultRecorder,
      ],
      useFactory: (
        db: StandaloneDatabase,
        keys: SecretKeyRing,
        deployment: StandaloneInvestigationDeployment,
        faults: FaultRecorder,
      ) =>
        new StandaloneRuleProposalRuntime(
          process.env.ESCALATOR_DATABASE_URL ?? "",
          db.workspaceId,
          keys,
          deployment,
          () => faults.record("loop.failed", { loop: "rule_proposals" }),
        ),
    },
    {
      provide: InvestigationReports,
      inject: [StandaloneDatabase, StandaloneInvestigationDeployment],
      useFactory: (
        db: StandaloneDatabase,
        deployment: StandaloneInvestigationDeployment,
      ) =>
        new InvestigationReports(
          new PostgresInvestigationReportRepository(db.pool),
          () => (deployment.enabled ? "configured" : "disabled"),
        ),
    },
    {
      provide: StandaloneInvestigationDeployment,
      useFactory: () =>
        StandaloneInvestigationDeployment.fromJSON(
          process.env.ESCALATOR_INVESTIGATION,
        ),
    },
    {
      provide: StandaloneInvestigationRuntime,
      inject: [
        StandaloneDatabase,
        SecretKeyRing,
        StandaloneInvestigationDeployment,
        FaultRecorder,
      ],
      useFactory: (
        db: StandaloneDatabase,
        keys: SecretKeyRing,
        deployment: StandaloneInvestigationDeployment,
        faults: FaultRecorder,
      ) =>
        new StandaloneInvestigationRuntime(
          process.env.ESCALATOR_DATABASE_URL ?? "",
          db.workspaceId,
          keys,
          deployment,
          () => faults.record("loop.failed", { loop: "investigation" }),
          db.repositoryConnections,
        ),
    },
  ],
})
export class StandaloneInvestigationModule {}
