import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  workspaceIdSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import {
  RuleProposalConsumer,
  RuleProposalGeneration,
} from "@bitsentry-escalator/features/application";
import { BoundedModelHttp } from "@bitsentry-escalator/features/investigation";
import { PostgresRuleProposalRepository } from "../../../platform/database/repositories.js";
import { PostgresRuleProposalClaims } from "../../../platform/database/rule-proposal-claims.js";
import { PostgresRuleProposalModelAccess } from "../../../platform/database/rule-proposal-model-access.js";
import { PollingRuntime } from "../polling-runtime.js";
import type { SecretKeyRing } from "../../../platform/secrets/keyring.js";
import type { StandaloneInvestigationDeployment } from "../investigation/deployment.js";
import { standaloneRuleProposalExecution } from "./execution.js";
/** A private pool and one model slot preserve paging and investigation capacity.
 * The existing AI deployment's enablement and egress rules also govern proposals. */
export class StandaloneRuleProposalRuntime extends PollingRuntime {
  constructor(
    connectionString: string,
    workspaceId: WorkspaceId,
    keys: SecretKeyRing,
    deployment: StandaloneInvestigationDeployment,
    onError: () => void,
  ) {
    super(deployment.pollEveryMs, onError);
    workspaceIdSchema.parse(workspaceId);
    if (!deployment.enabled) return;
    if (!connectionString)
      throw new Error("ESCALATOR_DATABASE_URL is required");
    const pool = new Pool({
      connectionString,
      max: 3,
      statement_timeout: 5000,
      connectionTimeoutMillis: 1000,
      idleTimeoutMillis: 30000,
    });
    this.pool = pool;
    pool.on("error", () => this.failed());
    const repository = new PostgresRuleProposalRepository(pool),
      claims = new PostgresRuleProposalClaims(pool);
    const generation = new RuleProposalGeneration(repository);
    this.consumer = new RuleProposalConsumer(
      {
        claim: (input) => claims.claim(input),
        heartbeat: (claim) => claims.heartbeat(claim),
        prepare: (claim) => generation.prepareInput(claim),
        complete: (claim, result) => generation.complete(claim, result),
        failed: (claim) => generation.failed(claim),
      },
      standaloneRuleProposalExecution(
        new PostgresRuleProposalModelAccess(repository),
        keys,
        new BoundedModelHttp(deployment.policy),
      ),
      { workspaceId, runtimeId: randomUUID(), token: randomUUID },
      (state) => {
        if (state !== "published" && state !== "stopped") this.failed();
      },
    );
  }
}
