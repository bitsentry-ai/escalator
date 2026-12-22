import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fixture, at } from "./conformance/rule-backtest-fixture.js";
import {
  ruleProposalClaimSchema,
  type RuleCandidateResult,
} from "../src/contracts/rule-proposal.js";
import { prepareRuleCandidate } from "../src/application/rules/prepare-candidate.js";
import {
  executeRuleProposalClaim,
  RuleProposalConsumer,
  type RuleProposalExecutionPort,
  type RuleProposalExecution,
} from "../src/application/rules/proposal-consumer.js";
function setup() {
  const snapshot = fixture(),
    workspaceId = snapshot.version.definition.workspaceId;
  const input = prepareRuleCandidate({
    source: {
      workspaceId,
      snapshot,
      inputHash: createHash("sha256")
        .update(JSON.stringify(snapshot))
        .digest("hex"),
    },
    labels: [],
    profileId: "model",
    candidateId: "candidate",
  });
  const claim = ruleProposalClaimSchema.parse({
    workspaceId,
    proposalId: "proposal",
    runtimeId: "runtime",
    token: "token",
    attempt: 1,
    leaseExpiresAt: at(22),
  });
  const result: RuleCandidateResult = {
    candidate: { ...snapshot.version, id: input.candidateId },
    rationale: "Review",
    destination: {
      provider: "ollama",
      model: "local",
      location: "local",
      origin: "http://localhost:11434",
    },
    sourceSnapshotId: input.sourceSnapshotId,
    sourceInputHash: input.sourceInputHash,
    trainingCutoffAt: input.context.cutoffAt,
    usage: { modelCalls: 1, outputTokens: 1 },
    reviewable: false,
  };
  const candidates: RuleCandidateResult[] = [];
  const failures: string[] = [];
  const port: RuleProposalExecutionPort = {
    claim: async () => claim,
    heartbeat: async () => true,
    prepare: async () => input,
    complete: async (_claim, candidate) => {
      candidates.push(candidate);
      return true;
    },
    failed: async (failed) => {
      failures.push(failed.proposalId);
      return true;
    },
  };
  const execute: RuleProposalExecution = async () => result;
  return { claim, input, candidates, failures, result, port, execute };
}
test("a generated candidate is published once through the durable port", async () => {
  const f = setup();
  assert.equal(
    await executeRuleProposalClaim(
      f.claim,
      f.port,
      f.execute,
      new AbortController().signal,
    ),
    "published",
  );
  assert.deepEqual(f.candidates, [f.result]);
  assert.deepEqual(f.failures, []);
});
test("a lost publication response is never followed by a failure write", async () => {
  const f = setup();
  f.port.complete = async (_claim, candidate) => {
    f.candidates.push(candidate);
    throw new Error("response lost after commit");
  };
  assert.equal(
    await executeRuleProposalClaim(
      f.claim,
      f.port,
      f.execute,
      new AbortController().signal,
    ),
    "publication_unknown",
  );
  assert.deepEqual(f.candidates, [f.result]);
  assert.deepEqual(f.failures, []);
});
test("shutdown interrupts a non-cooperative model and leaves the claim reclaimable", async () => {
  const f = setup(),
    stop = new AbortController();
  const execute: RuleProposalExecution = async () => {
    stop.abort();
    return new Promise(() => {});
  };
  assert.equal(
    await executeRuleProposalClaim(f.claim, f.port, execute, stop.signal),
    "stopped",
  );
  assert.deepEqual(f.candidates, []);
  assert.deepEqual(f.failures, []);
});
test("a model failure records a proposal failure without publishing", async () => {
  const f = setup();
  assert.equal(
    await executeRuleProposalClaim(
      f.claim,
      f.port,
      async () => {
        throw new Error("provider failed");
      },
      new AbortController().signal,
    ),
    "failed",
  );
  assert.deepEqual(f.failures, [f.claim.proposalId]);
  assert.deepEqual(f.candidates, []);
});
test("missing preparation and wrong-scope inputs never publish a candidate", async () => {
  const f = setup();
  f.port.prepare = async () => undefined;
  assert.equal(
    await executeRuleProposalClaim(
      f.claim,
      f.port,
      f.execute,
      new AbortController().signal,
    ),
    "unavailable",
  );
  f.port.prepare = async () => ({
    ...f.input,
    seedVersion: {
      ...f.input.seedVersion,
      definition: {
        ...f.input.seedVersion.definition,
        workspaceId: ruleProposalClaimSchema.parse({
          ...f.claim,
          workspaceId: "other",
        }).workspaceId,
      },
    },
  });
  assert.equal(
    await executeRuleProposalClaim(
      f.claim,
      f.port,
      f.execute,
      new AbortController().signal,
    ),
    "failed",
  );
  assert.deepEqual(f.candidates, []);
});
test("concurrent polls take one proposal and leave the next one queued", async () => {
  const f = setup();
  const queue = [f.claim, { ...f.claim, proposalId: "waiting" }];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.port.claim = async () => {
    await gate;
    return queue.shift();
  };
  const consumer = new RuleProposalConsumer(
    f.port,
    async () => new Promise(() => {}),
    {
      workspaceId: f.claim.workspaceId,
      runtimeId: f.claim.runtimeId,
      token: () => "token",
    },
  );
  const a = consumer.tick(),
    b = consumer.tick();
  release();
  await Promise.all([a, b]);
  assert.equal(consumer.active, 1);
  await consumer.tick();
  assert.deepEqual(
    queue.map((waiting) => waiting.proposalId),
    ["waiting"],
  );
  await consumer.stop();
  assert.equal(consumer.active, 0);
  assert.deepEqual(f.failures, []);
});
test("a claim for another runtime is rejected", async () => {
  const f = setup();
  f.port.claim = async () => ({ ...f.claim, runtimeId: "other" });
  let seen = "";
  const consumer = new RuleProposalConsumer(
    f.port,
    f.execute,
    {
      workspaceId: f.claim.workspaceId,
      runtimeId: f.claim.runtimeId,
      token: () => "token",
    },
    (state) => {
      seen = state;
    },
  );
  await consumer.tick();
  await consumer.stop();
  assert.equal(seen, "claim_failed");
  assert.deepEqual(f.candidates, []);
});
