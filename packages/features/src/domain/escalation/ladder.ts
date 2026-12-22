import { defaultEscalationSteps } from "../../contracts/escalation.js";
import {
  escalationPolicySchema,
  pagePolicySchema,
  utcTimestampSchema,
  type EscalationPolicy,
  type PolicySnapshot,
  type DeepReadonly,
  type EscalationStep,
} from "../../contracts/index.js";
function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}
/** Parse copies caller-owned arrays before freezing the immutable page policy. */
export function snapshotPolicy(value: unknown): DeepReadonly<EscalationPolicy> {
  return freeze(escalationPolicySchema.parse(value));
}
/** Terminal bounds and operator recipients must be chosen explicitly by the operator. */
export function defaultEscalationPolicy(
  input: Omit<EscalationPolicy, "steps">,
): DeepReadonly<EscalationPolicy> {
  return snapshotPolicy({ ...input, steps: defaultEscalationSteps() });
}
export function escalationSteps(
  snapshot: PolicySnapshot,
  createdAt: string,
): EscalationStep[] {
  const policy = pagePolicySchema.parse(snapshot);
  const created = Date.parse(utcTimestampSchema.parse(createdAt));
  const steps: EscalationStep[] = policy.steps.map((step) => ({
    id: step.id,
    target: step.target,
    dueAt: new Date(created + step.offsetMs).toISOString(),
  }));
  const end = policy.steps[policy.steps.length - 1].offsetMs;
  for (let reminder = 1; reminder <= policy.terminal.maxReminders; reminder++)
    steps.push({
      id: `reminder:${reminder}`,
      target: "fallback",
      dueAt: new Date(
        created + end + reminder * policy.terminal.reminderIntervalMs,
      ).toISOString(),
    });
  steps.push({
    id: "terminal",
    target: "operator",
    dueAt: new Date(
      created +
        end +
        (policy.terminal.maxReminders + 1) * policy.terminal.reminderIntervalMs,
    ).toISOString(),
  });
  return steps;
}
