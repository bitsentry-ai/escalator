import { registerJobHandler, type WorkHandlers } from "../jobs/scheduler.js";
import type { WatchdogJobs } from "./watchdog.js";
export function withWatchdogHandlers(
  handlers: WorkHandlers,
  jobs: WatchdogJobs,
): WorkHandlers {
  return registerJobHandler(
    handlers,
    jobs.kind,
    "Watchdog handler is already registered",
    (lease, signal) => jobs.run(lease, signal),
  );
}
