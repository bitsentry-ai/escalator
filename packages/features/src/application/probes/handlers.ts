import { registerJobHandler, type WorkHandlers } from "../jobs/scheduler.js";
import type { ProbeRepository } from "./ports.js";
import type { HttpProbeRunner } from "./http-runner.js";
import { ProbeExecutionJobs } from "./execute.js";
export const probeJobLane = ["probe.execute"] as const;
export function withProbeHandlers(
  handlers: WorkHandlers,
  repository: ProbeRepository,
  runner: Pick<HttpProbeRunner, "run">,
): WorkHandlers {
  const jobs = new ProbeExecutionJobs(repository, runner);
  return registerJobHandler(
    handlers,
    "probe.execute",
    "Probe handler already registered",
    (lease, signal) => jobs.execute(lease, signal),
  );
}
