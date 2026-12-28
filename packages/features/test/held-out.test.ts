import { ruleEvaluationSealSchema } from "../src/contracts/rule-evaluation.js";
import test from "node:test";
import { workspaceIdSchema } from "../src/contracts/identity.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fixture, at } from "./conformance/rule-backtest-fixture.js";
import { ruleReplaySnapshotSchema } from "../src/contracts/rule-replay.js";
import { storedRuleReplaySnapshotSchema } from "../src/contracts/replay-run.js";
import { deriveHeldOutReplay } from "../src/application/rules/held-out.js";
import { planRuleTuning } from "../src/application/rules/tuning.js";
import {
  encodeRuleReplayData,
  decodeRuleReplaySnapshot,
} from "../src/application/rules/replay-storage-codec.js";
const hash = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
function capture() {
  const old = fixture(),
    d = old.version.definition;
  const snapshot = ruleReplaySnapshotSchema.parse({
    ...old,
    snapshotAt: at(43201),
    lastDecisionAt: at(43200),
    complete: false,
    samples: [],
    coverage: [],
    policies: [],
    retained: {
      measurementHash: "a".repeat(64),
      policyFacts: [],
      policyComplete: false,
      history: {
        workspaceId: d.workspaceId,
        serviceId: d.serviceId,
        environmentId: d.environmentId,
        kind: d.selector.kind,
        streamId: d.selector.streamId,
        snapshotAt: at(43201),
        visibleAt: at(43201),
        startAt: at(0),
        endAt: at(43200),
        complete: false,
        configurations: [],
        receipts: [],
      },
    },
  });
  return storedRuleReplaySnapshotSchema.parse({
    workspaceId: d.workspaceId,
    snapshot,
    inputHash: hash(snapshot),
  });
}
test("held-out derivation fixes interval, seals candidate and preserves unknown coverage", () => {
  const source = capture(),
    candidate = { ...source.snapshot.version, id: "candidate" },
    result = deriveHeldOutReplay(source, candidate),
    plan = planRuleTuning(source.snapshot);
  assert.deepEqual(
    {
      firstDecisionAt: result.snapshot.firstDecisionAt,
      lastDecisionAt: result.snapshot.lastDecisionAt,
    },
    plan.heldOut,
  );
  assert.equal(result.snapshot.evaluation?.candidateHash, hash(candidate));
  assert.equal(result.snapshot.evaluation?.sourceInputHash, source.inputHash);
  assert.equal(result.snapshot.complete, false);
  assert.equal(result.snapshot.retained?.policyComplete, false);
  assert.equal(result.snapshot.retained?.baselines, undefined);
  assert.equal(result.inputHash, hash(result.snapshot));
  assert.equal(source.snapshot.evaluation, undefined);
  const restored = decodeRuleReplaySnapshot(
    source.workspaceId,
    JSON.parse(encodeRuleReplayData(source.workspaceId, "snapshot", result)),
  );
  assert.deepEqual(restored, result);
});
test("one source has one deterministic held-out slot, regardless of candidate edits", () => {
  const source = capture(),
    a = deriveHeldOutReplay(source, { ...source.snapshot.version, id: "a" }),
    b = deriveHeldOutReplay(source, { ...source.snapshot.version, id: "b" });
  assert.equal(a.snapshot.snapshotId, b.snapshot.snapshotId);
  assert.notEqual(a.inputHash, b.inputHash);
  assert.throws(
    () => deriveHeldOutReplay(a, a.snapshot.version),
    /original retained capture/,
  );
});
test("untrusted hash, foreign scope and changed cadence are rejected", () => {
  const s = capture(),
    candidate = structuredClone(s.snapshot.version);
  assert.throws(
    () => deriveHeldOutReplay({ ...s, inputHash: "0".repeat(64) }, candidate),
    /integrity/,
  );
  candidate.definition.workspaceId = workspaceIdSchema.parse("other");
  assert.throws(() => deriveHeldOutReplay(s, candidate), /scope_violation/);
  candidate.definition.workspaceId = workspaceIdSchema.parse("org");
  candidate.definition.stepSeconds = 120;
  candidate.definition.windowSeconds = 120;
  assert.throws(() => deriveHeldOutReplay(s, candidate), /cadence/);
});

test("stored evaluation seals reject a shortened gap and submillisecond cutoffs", () => {
  const source = capture(),
    sealed = deriveHeldOutReplay(source, {
      ...source.snapshot.version,
      id: "candidate",
    }).snapshot.evaluation!;
  assert.equal(
    ruleEvaluationSealSchema.safeParse({
      ...sealed,
      trainingCutoffAt: sealed.firstDecisionAt,
    }).success,
    false,
  );
  assert.equal(
    ruleEvaluationSealSchema.safeParse({
      ...sealed,
      trainingCutoffAt: sealed.trainingCutoffAt.replace(".000Z", ".000001Z"),
    }).success,
    false,
  );
});
