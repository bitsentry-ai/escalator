import { DeploymentPreflight } from "../../src/application/deploy/preflight.js";
import { DeploymentManagement } from "../../src/application/deploy/management.js";
import { MemoryCoverageRepository } from "../conformance/memory-coverage.js";
import { seedCoverageFixture } from "../conformance/coverage.js";
import {
  workspaceIdSchema,
  responderIdSchema,
  type Actor,
  type DeploymentToken,
} from "../../src/contracts/index.js";
export const input = {
  version: 1 as const,
  source: "ci",
  externalId: "run-1",
  environmentId: "prod",
};
/** A target with coverage, its administrator, and the services that act on it. */
export async function fixture() {
  let at = Date.parse("2026-10-04T12:00:00.000Z"),
    sequence = 0,
    enabled = true;
  const repository = new MemoryCoverageRepository({ now: () => new Date(at) });
  const actor: Actor = {
    workspaceId: workspaceIdSchema.parse("preflight-workspace"),
    responderId: responderIdSchema.parse("operator"),
    role: "administrator",
  };
  await seedCoverageFixture(
    {
      repository,
      configuration: repository.configuration,
      work: repository.work,
      providerSecret: async () => "fixture-secret",
      dispose: async () => {},
    },
    actor.workspaceId,
  );
  const ids = () => `preflight-${++sequence}`;
  const management = new DeploymentManagement(repository, ids);
  const service = new DeploymentPreflight(
    repository,
    ids,
    (scope) => enabled && scope === actor.workspaceId,
  );
  const issue = (
    capabilities: DeploymentToken["capabilities"] = ["deployment:write"],
    mappedDeployerId: DeploymentToken["mappedDeployerId"] = responderIdSchema.parse(
      "primary",
    ),
  ) =>
    management.issueToken(actor, {
      targetId: "target",
      capabilities,
      mappedDeployerId,
      ttlSeconds: 3600,
    });
  return {
    repository,
    actor,
    ids,
    management,
    service,
    issue,
    advance: (ms: number) => {
      at += ms;
    },
    disable: () => {
      enabled = false;
    },
    audit: () =>
      repository.transaction(actor.workspaceId, (tx) =>
        tx.audit.list({ limit: 100 }),
      ),
  };
}
