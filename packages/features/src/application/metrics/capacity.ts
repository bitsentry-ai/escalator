import type { MetricMonitor } from "../../contracts/metric-records.js";
import type { MetricsTransaction } from "./ports.js";
import {
  assertWithinMonitorLimits,
  defaultMonitorLimits,
  monitorLimitsSchema,
  type CapacityLimitCode,
  type MonitorLimits,
} from "../probes/monitor-limits.js";

export const metricLimitsSchema = monitorLimitsSchema;
export type MetricLimits = MonitorLimits;
export const defaultMetricLimits = defaultMonitorLimits;
export class MetricCapacityError extends Error {
  constructor(readonly code: CapacityLimitCode) {
    super(code);
  }
}
const requestUnits = (value: MetricMonitor) =>
  Math.ceil(10000 / value.stepSeconds);
export async function assertMetricCapacity(
  tx: MetricsTransaction,
  candidate: MetricMonitor,
  limits: MetricLimits,
): Promise<void> {
  metricLimitsSchema.parse(limits);
  await tx.metrics.lockCapacity();
  const existing = await tx.metrics.capacitySummary(candidate.id);
  assertWithinMonitorLimits(
    {
      count: existing.count + 1,
      active: existing.active + (candidate.enabled ? 1 : 0),
      units: existing.units + (candidate.enabled ? requestUnits(candidate) : 0),
    },
    limits,
    (code) => {
      throw new MetricCapacityError(code);
    },
  );
}
