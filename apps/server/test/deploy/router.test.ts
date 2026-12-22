import test from "node:test";
import assert from "node:assert/strict";
import { deploymentsRouter } from "../../src/features/deploy/deploy.router.js";
import { routerContext } from "../trpc/router-context.js";
test("a coverage override requires a non-blank reason", async () => {
  const caller = deploymentsRouter.createCaller(
    routerContext({ deploymentPreflight: { override: async () => ({}) } }),
  );
  await assert.rejects(
    caller.overrideCoverage({
      targetId: "target",
      decisionId: "decision",
      key: "override",
      reason: "   ",
    }),
    { code: "BAD_REQUEST" },
  );
});
