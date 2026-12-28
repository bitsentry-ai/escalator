import type { Pool } from "pg";
interface PolledConsumer {
  tick(): Promise<unknown>;
  stop(): Promise<unknown>;
}
/** Owns one private pool and one timer. Without a consumer the runtime is disabled. */
export abstract class PollingRuntime {
  protected pool: Pool | undefined;
  protected consumer: PolledConsumer | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  constructor(
    private readonly pollEveryMs: number,
    private readonly onError: () => void,
  ) {}
  protected failed(): void {
    try {
      this.onError();
    } catch {
      /* Telemetry cannot stop polling. */
    }
  }
  onApplicationBootstrap(): void {
    if (this.consumer && !this.stopped && !this.timer)
      this.timer = setTimeout(() => void this.poll(), 0);
  }
  private async poll(): Promise<void> {
    if (this.stopped || !this.consumer) return;
    try {
      await this.consumer.tick();
    } catch {
      this.failed();
    } finally {
      if (!this.stopped)
        this.timer = setTimeout(() => void this.poll(), this.pollEveryMs);
    }
  }
  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.consumer?.stop();
    await this.pool?.end();
  }
}
