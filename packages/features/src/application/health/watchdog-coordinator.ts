import type { WorkspaceId } from "../../contracts/index.js";
import type { FoundationRepository } from "../ports/persistence.js";
import { WorkPoller } from "../jobs/poller.js";
import {
  enqueueWatchdog,
  watchdogConfigSchema,
  type WatchdogConfig,
} from "./watchdog.js";
/** This loop only seeds durable intents. Its timer is never evidence of operational health. */
export class WatchdogCoordinator {
  private readonly poller: WorkPoller;
  constructor(
    repository: FoundationRepository,
    scope: WorkspaceId,
    config: WatchdogConfig,
    onError: (error: unknown) => void,
  ) {
    const snapshot = Object.freeze(watchdogConfigSchema.parse(config));
    this.poller = new WorkPoller(
      async () => {
        await enqueueWatchdog(repository, scope, snapshot);
        return "idle";
      },
      // Seed each bucket within ten seconds without a write every five seconds.
      {
        intervalMs: Math.min(10_000, snapshot.intervalSeconds * 250),
        batchSize: 1,
        onError,
      },
    );
  }
  start() {
    this.poller.start();
  }
  stop() {
    return this.poller.stop();
  }
}
