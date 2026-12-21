import { registerJobHandler, type WorkHandlers } from "../jobs/scheduler.js";
import type { HeartbeatRepository } from "./heartbeat-ports.js";
import { HeartbeatJobs } from "./heartbeat-jobs.js";
export const heartbeatJobLane = ["heartbeat.deadline"] as const;
export function withHeartbeatHandlers(
  handlers: WorkHandlers,
  repository: HeartbeatRepository,
): WorkHandlers {
  const jobs = new HeartbeatJobs(repository);
  return registerJobHandler(
    handlers,
    "heartbeat.deadline",
    "Heartbeat handler already registered",
    (lease) => jobs.miss(lease),
  );
}
