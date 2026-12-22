type Outcome = "idle" | "completed" | "retry" | "wait" | "failed" | "stale";
async function drainBatch(
  active: () => boolean,
  runOne: () => Promise<Outcome>,
  batchSize: number,
  onError: (error: unknown) => void,
): Promise<void> {
  try {
    for (let count = 0; active() && count < batchSize; count++) {
      if ((await runOne()) === "idle") break;
    }
  } catch (error) {
    // The next poll may recover a database outage. Never log payloads or secrets.
    try {
      onError(error);
    } catch {
      /* Observability must not stop retries. */
    }
  }
}
/** Drains one worker's queue when woken; never runs two batches at once. */
export class WorkDrain {
  private active = false;
  private pending: Promise<void> | undefined;
  constructor(
    private readonly runOne: () => Promise<Outcome>,
    private readonly batchSize: number,
    private readonly onError: (error: unknown) => void,
  ) {}
  get busy(): boolean {
    return this.pending !== undefined;
  }
  start(): void {
    this.active = true;
  }
  wake(): void {
    if (!this.active || this.pending) return;
    this.pending = drainBatch(
      () => this.active,
      this.runOne,
      this.batchSize,
      this.onError,
    ).finally(() => {
      this.pending = undefined;
    });
  }
  stop(): Promise<void> {
    this.active = false;
    return this.pending ?? Promise.resolve();
  }
}
export interface PollerOptions {
  intervalMs: number;
  batchSize: number;
  /** Receives what the poll threw; it must not throw back. */
  onError(error: unknown): void;
}
/** One queue per poller keeps slow delivery attempts separate from deadline jobs. */
export class WorkPoller {
  private active = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  constructor(
    private readonly runOne: () => Promise<Outcome>,
    private readonly options: PollerOptions,
  ) {
    if (
      !Number.isSafeInteger(options.intervalMs) ||
      options.intervalMs < 1 ||
      options.intervalMs > 60_000 ||
      !Number.isSafeInteger(options.batchSize) ||
      options.batchSize < 1 ||
      options.batchSize > 100
    ) {
      throw new Error("Invalid work poller bounds");
    }
  }
  start(): void {
    if (this.stopping) throw new Error("Work poller is stopping");
    if (this.active) return;
    this.active = true;
    this.schedule(0);
  }
  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pending = Promise.resolve()
        .then(() => this.drain())
        .finally(() => {
          this.pending = undefined;
          if (this.active) this.schedule(this.options.intervalMs);
        });
    }, delay);
  }
  private drain(): Promise<void> {
    return drainBatch(
      () => this.active,
      this.runOne,
      this.options.batchSize,
      this.options.onError,
    );
  }
  /** Await the bounded attempt before the host disconnects its database. */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.active = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopping = (this.pending ?? Promise.resolve()).finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
}
