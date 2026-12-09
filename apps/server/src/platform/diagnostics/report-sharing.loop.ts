import type { OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import {
  buildSharingBatch,
  type FaultBuffer,
  type ReportSharingStore,
} from "@bitsentry-escalator/features/application";
import type { ChannelHttpTransport } from "@bitsentry-escalator/features/channels";
import type {
  DiagnosticsReport,
  ReportSharingState,
} from "@bitsentry-escalator/features/contracts";

export interface ReportSharingLoopOptions {
  sharing: ReportSharingState;
  destination: { host: string; token: string };
  store: ReportSharingStore;
  transport: ChannelHttpTransport;
  report(): Promise<DiagnosticsReport>;
  faults: Pick<FaultBuffer, "take"> | undefined;
  log(message: string): void;
  warn(message: string): void;
  now?: () => number;
  firstDelayMs?: number;
  intervalMs?: number;
}
export const sharingNotice =
  "Report sharing is on: once a day a report of counts and up to 20 scrubbed errors (the same content as EscalatorFault log lines) is sent to BitSentry. To turn it off, set ESCALATOR_TELEMETRY=off in app.env and restart. See docs/diagnostics.md.";
/** Never throws into the server and never records its own failures as faults. */
export class ReportSharingLoop
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private stopped = false;
  constructor(private readonly options: ReportSharingLoopOptions) {}
  onApplicationBootstrap(): void {
    if (this.options.sharing !== "on" || this.stopped) return;
    this.options.log(sharingNotice);
    this.schedule(this.options.firstDelayMs ?? 5 * 60_000);
  }
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.controller?.abort();
    await this.running;
  }
  /** One tick at a time; an overlapping call joins the tick in progress. */
  tick(): Promise<void> {
    if (this.options.sharing !== "on" || this.stopped) return Promise.resolve();
    this.running ??= this.run()
      .catch(() => undefined)
      .finally(() => {
        this.running = undefined;
        this.controller = undefined;
      });
    return this.running;
  }
  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.tick().then(() => {
        if (!this.stopped) this.schedule(this.options.intervalMs ?? 3_600_000);
      });
    }, delayMs);
    this.timer.unref();
  }
  private async run(): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    const { store, destination } = this.options;
    await store.arm(signal);
    const installId = await store.claim(signal);
    if (!installId) return;
    const taken = this.options.faults?.take() ?? { faults: [], dropped: 0 };
    const report = await this.options.report();
    const body = buildSharingBatch({
      token: destination.token,
      installId,
      timestamp: new Date((this.options.now ?? Date.now)()).toISOString(),
      report,
      ...taken,
    });
    if (body === undefined || signal.aborted) return;
    let status: number;
    try {
      ({ status } = await this.options.transport.send({
        url: `${destination.host}/batch/`,
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal,
      }));
    } catch {
      if (!signal.aborted)
        this.options.warn("Report sharing send failed: request failed");
      return;
    }
    if (status < 200 || status > 299)
      this.options.warn(`Report sharing send failed: status ${status}`);
  }
}
