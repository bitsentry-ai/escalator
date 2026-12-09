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
/** Items an operator should look at. A section that could not be read is flagged, never counted as zero.
 * A failed attempt may still succeed, so it is not counted. Failed work is counted from the 7-day
 * section, and from memory only when that section could not be read. */
export function attentionSummary(
  report: Pick<DiagnosticsReport, "attention" | "readiness" | "faults">,
): { items: number; unavailable: boolean } {
  const { attention, readiness, faults } = report;
  let items =
    faults.counts["loop.failed"] +
    faults.counts["request.failed"] +
    (attention ? 0 : faults.counts["job.failed"]);
  if (attention)
    items +=
      Object.values(attention.failedDeliveries).reduce(
        (total, reasons) => total + sum(reasons),
        0,
      ) +
      attention.uncoveredSteps +
      attention.exhaustedPages +
      sum(attention.failedWork);
  if (readiness && !readiness.ready)
    items += Math.max(1, readiness.reasons.length);
  return { items, unavailable: !attention || !readiness };
}
