import type { MetricMonitor } from "../../contracts/metric-records.js";
import {
  assertMonitorCapacity,
  type MonitorLimits,
} from "../probes/monitor-limits.js";
import type { MetricsTransaction } from "./ports.js";
export function assertMetricCapacity(
  tx: MetricsTransaction,
  candidate: MetricMonitor,
  limits: MonitorLimits,
): Promise<void> {
  return assertMonitorCapacity(
    tx.metrics,
    candidate,
    Math.ceil(10000 / candidate.stepSeconds),
    limits,
  );
}
