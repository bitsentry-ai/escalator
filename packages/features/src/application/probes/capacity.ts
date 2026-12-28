import type { Probe } from "../../contracts/probes.js";
import { assertMonitorCapacity, type MonitorLimits } from "./monitor-limits.js";
import type { ProbeTransaction } from "./ports.js";
export function assertProbeCapacity(
  tx: ProbeTransaction,
  candidate: Probe,
  limits: MonitorLimits,
): Promise<void> {
  return assertMonitorCapacity(
    tx.probes,
    candidate,
    Math.ceil(candidate.config.timeoutMs / candidate.intervalSeconds),
    limits,
  );
}
