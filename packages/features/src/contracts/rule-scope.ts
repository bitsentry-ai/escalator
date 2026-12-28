import type { IncidentLabel } from "./rule-label.js";
import type { DetectionRule } from "./rules.js";
type RuleStream = Pick<
  DetectionRule,
  "workspaceId" | "serviceId" | "environmentId"
> &
  Pick<DetectionRule["selector"], "kind" | "streamId">;
export function outsideRuleScope(
  value: RuleStream,
  rule: DetectionRule,
): boolean {
  return (
    value.workspaceId !== rule.workspaceId ||
    value.serviceId !== rule.serviceId ||
    value.environmentId !== rule.environmentId ||
    value.kind !== rule.selector.kind ||
    value.streamId !== rule.selector.streamId
  );
}
export function labelOutsideRuleScope(
  label: IncidentLabel,
  rule: DetectionRule,
): boolean {
  const { kind, id: streamId } = label.stream;
  return outsideRuleScope({ ...label, kind, streamId }, rule);
}
