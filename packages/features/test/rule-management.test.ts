import { RuleRequestError } from "../src/application/rules/request-error.js";
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, at } from "./conformance/rule-backtest-fixture.js";
import { ruleCatalogEntrySchema } from "../src/contracts/rule-catalog.js";
import { ruleReplayRunSchema } from "../src/contracts/replay-run.js";
import { responderIdSchema, type Actor } from "../src/contracts/identity.js";
import { createRuleDraftSchema } from "../src/contracts/rule-management.js";
import { RuleManagement } from "../src/application/rules/management.js";
import { ruleRequestFailure } from "../src/application/rules/request-error.js";
function setup() {
  const s = fixture(),
    definition = s.version.definition;
  const actor: Actor = {
    workspaceId: definition.workspaceId,
    responderId: responderIdSchema.parse("owner"),
    role: "administrator",
  };
  const entry = ruleCatalogEntrySchema.parse({
    id: s.version.id,
    workspaceId: actor.workspaceId,
    serviceId: definition.serviceId,
    environmentId: definition.environmentId,
    title: "Availability",
    revision: 2,
    versionRevision: 1,
    generation: 0,
    status: "draft",
    originProposalId: null,
    createdAt: at(0),
    updatedAt: at(1),
  });
  const saved: unknown[] = [];
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected operation");
  };
  const management = new RuleManagement(
    {
      list: unexpected,
      get: async () => ({ entry, version: s.version }),
      history: unexpected,
      export: unexpected,
    },
    {
      create: async (_actor, raw) => {
        saved.push(raw);
        return entry;
      },
      edit: unexpected,
      adopt: unexpected,
    },
    { review: unexpected, activate: unexpected, retire: unexpected },
    {
      create: async (actor) =>
        ruleReplayRunSchema.parse({
          id: "run",
          workspaceId: actor.workspaceId,
          snapshotId: "snapshot",
          inputHash: "a".repeat(64),
          revision: 1,
          status: "queued",
          nextBatch: 0,
          cursor: null,
          decisionCount: 0,
          createdAt: at(20),
          updatedAt: at(20),
        }),
    },
    { request: unexpected },
    {
      detail: unexpected,
      replays: unexpected,
      replay: unexpected,
      proposals: unexpected,
      proposal: unexpected,
    },
  );
  const { workspaceId, ...local } = definition;
  void workspaceId;
  return { management, actor, entry, local, saved };
}
test("manual rule inputs bind the host tenant and revalidate the evaluator", async () => {
  const f = setup();
  await f.management.create(f.actor, {
    title: "Availability",
    definition: f.local,
  });
  assert.throws(() =>
    f.management.create(f.actor, {
      title: "Bad",
      definition: { ...f.local, workspaceId: "foreign" },
    }),
  );
  assert.throws(() =>
    f.management.create(f.actor, {
      title: "Bad",
      definition: { ...f.local, windowSeconds: 61 },
    }),
  );
  assert.deepEqual(f.saved, [
    {
      title: "Availability",
      definition: { ...f.local, workspaceId: f.actor.workspaceId },
    },
  ]);
});
test("capture refuses supplied evidence and a stale rule revision", async () => {
  const f = setup(),
    input = {
      ruleId: f.entry.id,
      expectedRevision: 2,
      firstDecisionAt: at(1),
      lastDecisionAt: at(10),
    };
  assert.deepEqual(await f.management.replay(f.actor, input), {
    id: "run",
    snapshotId: "snapshot",
  });
  await assert.rejects(
    f.management.replay(f.actor, { ...input, coverage: [] }),
  );
  await assert.rejects(
    f.management.replay(f.actor, { ...input, expectedRevision: 1 }),
    /changed concurrently/,
  );
});
test("transport errors redact validation contents and unknown infrastructure details", () => {
  const parsed = createRuleDraftSchema.safeParse({
    privateEndpoint: "https://private.invalid",
  });
  assert.equal(parsed.success, false);
  if (!parsed.success)
    assert.deepEqual(ruleRequestFailure(parsed.error), {
      code: "BAD_REQUEST",
      message: "Invalid rule request",
    });
  assert.equal(
    ruleRequestFailure(new Error("Rule approval forbidden")),
    undefined,
  );
  assert.equal(
    ruleRequestFailure(new Error("password=private database details")),
    undefined,
  );
  assert.equal(
    ruleRequestFailure(
      new RuleRequestError("CONFLICT", "diagnostic wording changed"),
    )?.code,
    "CONFLICT",
  );
  assert.equal(
    ruleRequestFailure(new RuleRequestError("FORBIDDEN", "another diagnostic"))
      ?.code,
    "FORBIDDEN",
  );
});
