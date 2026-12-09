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
}
export const sharingNotice =
  "Report sharing is on: once a day a report of counts and up to 20 scrubbed errors (a subset of the EscalatorFault log lines) is sent to BitSentry. To turn it off, set ESCALATOR_TELEMETRY=off in app.env and restart. See docs/diagnostics.md.";
/** Never throws into the server and never records its own failures as faults. */
export class ReportSharingLoop
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private stopped = false;
  private warnedState = false;
  constructor(private readonly options: ReportSharingLoopOptions) {}
  onApplicationBootstrap(): void {
    if (this.options.sharing !== "on" || this.stopped) return;
    this.options.log(sharingNotice);
    this.schedule(5 * 60_000);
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
        if (!this.stopped) this.schedule(3_600_000);
      });
    }, delayMs);
    this.timer.unref();
  }
  private async run(): Promise<void> {
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    const { store, destination } = this.options;
    let installId: string | null;
    try {
      await store.arm(signal);
      installId = await store.claim(signal);
    } catch {
      if (!signal.aborted && !this.warnedState) {
        this.warnedState = true;
        this.options.warn(
          "Report sharing skipped: sharing state unavailable. After an upgrade, re-run deploy/runtime-grants.sql.",
        );
      }
      return;
    }
    if (!installId || signal.aborted) return;
    const taken = this.options.faults?.take() ?? { faults: [], dropped: 0 };
    const report = await this.options.report().catch(() => undefined);
    if (signal.aborted) return;
    const body =
      report &&
      buildSharingBatch({
        token: destination.token,
        installId,
        timestamp: new Date((this.options.now ?? Date.now)()).toISOString(),
        report,
        ...taken,
      });
    if (!body) {
      this.options.warn("Report sharing skipped: report unavailable");
      return;
    }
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
