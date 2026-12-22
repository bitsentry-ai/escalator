import {
  setupMilestones,
  type DiagnosticsReport,
  type DiagnosticsSetup,
} from "../../contracts/index.js";

export type SetupMilestone = (typeof setupMilestones)[number];
/** The first milestone in checklist order that is not done, or null when setup is complete. */
export function nextSetupStep(setup: DiagnosticsSetup): SetupMilestone | null {
  return setupMilestones.find((milestone) => !setup[milestone]) ?? null;
}
const sum = (counts: Record<string, number>) =>
  Object.values(counts).reduce((total, value) => total + value, 0);
/** Failed work per kind, taking the larger of the stored 7-day count and the in-memory count.
 * A repeating job or an escalation step that used its retries is re-armed, so only the in-memory count sees it. */
function failedWork(
  inMemory: Record<string, number>,
  stored?: Record<string, number>,
): number {
  return Object.entries(inMemory).reduce(
    (total, [kind, count]) => total + Math.max(count, stored?.[kind] ?? 0),
    0,
  );
}
/** Items an operator should look at. A section that could not be read is flagged, never counted as zero.
 * A failed attempt may still succeed, so it is not counted. */
export function attentionSummary(
  report: Pick<DiagnosticsReport, "attention" | "readiness" | "faults">,
): { items: number; unavailable: boolean } {
  const { attention, readiness, faults } = report;
  let items =
    faults.counts["loop.failed"] +
    faults.counts["request.failed"] +
    failedWork(faults.failedWork, attention?.failedWork);
  if (attention)
    items +=
      Object.values(attention.failedDeliveries).reduce(
        (total, reasons) => total + sum(reasons),
        0,
      ) +
      attention.uncoveredSteps +
      attention.exhaustedPages;
  if (readiness && !readiness.ready)
    items += Math.max(1, readiness.reasons.length);
  return { items, unavailable: !attention || !readiness };
}
