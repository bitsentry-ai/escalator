import { registerJobHandler, type WorkHandlers } from "../jobs/scheduler.js";
import type { MetricsRepository } from "./ports.js";
import type { PrometheusMetricsReader } from "../../adapters/metrics/reader.js";
import { MetricPollingJobs } from "./jobs.js";
export const metricJobLane = ["metrics.poll"] as const;
export function withMetricHandlers(
  handlers: WorkHandlers,
  repository: MetricsRepository,
  reader: Pick<PrometheusMetricsReader, "read">,
): WorkHandlers {
  const jobs = new MetricPollingJobs(repository, reader);
  return registerJobHandler(
    handlers,
    "metrics.poll",
    "Metric handler already registered",
    (lease, signal) => jobs.poll(lease, signal),
  );
}
