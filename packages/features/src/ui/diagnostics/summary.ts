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
/** Items an operator should look at. A section that could not be read is flagged, never counted as zero. */
export function attentionSummary(
  report: Pick<DiagnosticsReport, "attention" | "readiness" | "faults">,
): { items: number; unavailable: boolean } {
  const { attention, readiness, faults } = report;
  let items = sum(faults.counts);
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
