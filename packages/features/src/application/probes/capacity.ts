import type { Probe } from "../../contracts/probes.js";
import type { ProbeTransaction } from "./ports.js";
import {
  assertWithinMonitorLimits,
  defaultMonitorLimits,
  monitorLimitsSchema,
  type CapacityLimitCode,
  type MonitorLimits,
} from "./monitor-limits.js";

export const probeLimitsSchema = monitorLimitsSchema;
export type ProbeLimits = MonitorLimits;
export const defaultProbeLimits = defaultMonitorLimits;
export class ProbeCapacityError extends Error {
  constructor(readonly code: CapacityLimitCode) {
    super(code);
  }
}
const requestUnits = (value: Probe) =>
  Math.ceil(value.config.timeoutMs / value.intervalSeconds);
export async function assertProbeCapacity(
  tx: ProbeTransaction,
  candidate: Probe,
  limits: ProbeLimits,
): Promise<void> {
  probeLimitsSchema.parse(limits);
  await tx.probes.lockCapacity();
  const existing = await tx.probes.capacitySummary(candidate.id);
  assertWithinMonitorLimits(
    {
      count: existing.count + 1,
      active: existing.active + (candidate.enabled ? 1 : 0),
      units: existing.units + (candidate.enabled ? requestUnits(candidate) : 0),
    },
    limits,
    (code) => {
      throw new ProbeCapacityError(code);
    },
  );
}
