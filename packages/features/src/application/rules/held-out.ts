import { hash } from "../json.js";
import {
  detectionRuleVersionSchema,
  type DetectionRuleVersion,
} from "../../contracts/rule-state.js";
import { ruleReplaySnapshotSchema } from "../../contracts/rule-replay.js";
import {
  storedRuleReplaySnapshotSchema,
  type StoredRuleReplaySnapshot,
} from "../../contracts/replay-run.js";
import { ruleEvaluationSealSchema } from "../../contracts/rule-evaluation.js";
import { compareUtcTimestamps } from "../../contracts/timestamps.js";
import { PersistenceError } from "../ports/persistence.js";
import { pagingWorkId } from "../paging/work-ids.js";
import { planRuleTuning } from "./tuning.js";
/** Internal derivation from a server-loaded immutable capture. Never accept a
 * caller's samples, cutoffs, coverage or historical policy as trusted evidence. */
export function deriveHeldOutReplay(
  raw: StoredRuleReplaySnapshot,
  candidateRaw: DetectionRuleVersion,
): StoredRuleReplaySnapshot {
  const source = storedRuleReplaySnapshotSchema.parse(raw),
    s = source.snapshot,
    version = detectionRuleVersionSchema.parse(candidateRaw),
    d = version.definition,
    original = s.version.definition;
  if (hash(s) !== source.inputHash)
    throw new Error("Source snapshot integrity mismatch");
  if (s.evaluation || s.candidateEvaluation || !s.retained)
    throw new Error(
      "Held-out evaluation requires an original retained capture",
    );
  if (
    d.workspaceId !== source.workspaceId ||
    d.serviceId !== original.serviceId ||
    d.environmentId !== original.environmentId ||
    d.selector.kind !== original.selector.kind ||
    d.selector.streamId !== original.selector.streamId
  )
    throw new PersistenceError("scope_violation");
  if (
    version.revision !== 1 ||
    d.stepSeconds !== original.stepSeconds ||
    (d.collectionDelaySeconds ?? 0) !== (original.collectionDelaySeconds ?? 0)
  )
    throw new Error(
      "Candidate must use the captured cadence and collection delay",
    );
  const plan = planRuleTuning(s);
  if (!plan.heldOut)
    throw new Error("Insufficient history for held-out evaluation");
  const range = plan.heldOut,
    delay = (d.collectionDelaySeconds ?? 0) * 1000;
  const startAt = new Date(
      Date.parse(range.firstDecisionAt) - delay - d.windowSeconds * 1000,
    ).toISOString(),
    endAt = new Date(Date.parse(range.lastDecisionAt) - delay).toISOString();
  if (
    compareUtcTimestamps(startAt, s.retained.history.startAt) < 0 ||
    compareUtcTimestamps(endAt, s.retained.history.endAt) > 0
  )
    throw new Error("Candidate exceeds captured history");
  const evaluation = ruleEvaluationSealSchema.parse({
    kind: "held_out",
    strategy: plan.strategy,
    sourceSnapshotId: s.snapshotId,
    sourceInputHash: source.inputHash,
    candidateHash: hash(version),
    trainingCutoffAt: plan.training.lastDecisionAt,
    ...range,
    gapSeconds: plan.gapSeconds,
  });
  const snapshot = ruleReplaySnapshotSchema.parse({
    ...s,
    ...range,
    version,
    evaluation,
    snapshotId: pagingWorkId(
      source.workspaceId,
      "rule-held-out-snapshot",
      s.snapshotId,
    ),
    retained: {
      history: { ...s.retained.history, startAt, endAt },
      measurementHash: s.retained.measurementHash,
      policyFacts: s.retained.policyFacts,
      policyComplete: s.retained.policyComplete,
    },
  });
  return storedRuleReplaySnapshotSchema.parse({
    workspaceId: source.workspaceId,
    snapshot,
    inputHash: hash(snapshot),
  });
}
