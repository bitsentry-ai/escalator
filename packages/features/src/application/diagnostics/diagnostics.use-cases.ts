import {
  diagnosticsReportSchema,
  diagnosticsSectionSchemas,
  hasCapability,
  type Actor,
  type DiagnosticsReport,
  type Release,
  type WorkspaceId,
} from "../../contracts/index.js";
import type { OperationalHealth } from "../health/health.js";
import type { FaultRecorder } from "./recorder.js";

type Sections = typeof diagnosticsSectionSchemas;
export type DiagnosticsSections = {
  schemaVersion: number | null;
} & { [K in keyof Sections]: unknown };
/** Bounded, read-only and scoped; a section that fails or times out comes back as null. */
export interface DiagnosticsReader {
  read(
    workspaceId: WorkspaceId,
    signal: AbortSignal,
  ): Promise<DiagnosticsSections>;
}
export class DiagnosticsAccessError extends Error {
  constructor(readonly code: "forbidden") {
    super(code);
  }
}
const readTimeoutMs = 6000;
const cacheMs = 15_000;
const unavailable: DiagnosticsSections = {
  schemaVersion: null,
  setup: null,
  configuration: null,
  activity: null,
  attention: null,
};
function section<K extends keyof Sections>(
  key: K,
  value: unknown,
): DiagnosticsReport[K] {
  const parsed = diagnosticsSectionSchemas[key].safeParse(value);
  return parsed.success ? (parsed.data as DiagnosticsReport[K]) : null;
}
/** Concurrent callers share one read and a finished report is reused briefly, so the
 * report never competes with paging for database connections. */
export class DiagnosticsUseCases {
  private pending:
    | { workspaceId: WorkspaceId; report: Promise<DiagnosticsReport> }
    | undefined;
  private cached:
    | { workspaceId: WorkspaceId; at: number; report: DiagnosticsReport }
    | undefined;
  constructor(
    private readonly reader: DiagnosticsReader,
    private readonly health: { check(): Promise<OperationalHealth> },
    private readonly faults: Pick<FaultRecorder, "snapshot">,
    private readonly versions: { release: Release; contractVersion: number },
    private readonly now: () => number = Date.now,
  ) {}
  report(actor: Actor): Promise<DiagnosticsReport> {
    if (!hasCapability(actor.role, "audit:read"))
      return Promise.reject(new DiagnosticsAccessError("forbidden"));
    return this.sharedReport(actor.workspaceId);
  }
  /** For the host's own trusted workspace, with no signed-in actor. Shares the read and
   * cache with `report`. */
  sharedReport(workspaceId: WorkspaceId): Promise<DiagnosticsReport> {
    const now = this.now();
    const cached = this.cached;
    if (
      cached?.workspaceId === workspaceId &&
      now >= cached.at &&
      now - cached.at < cacheMs
    )
      return Promise.resolve(cached.report);
    if (this.pending?.workspaceId === workspaceId) return this.pending.report;
    const report = this.build(workspaceId).finally(() => {
      if (this.pending?.report === report) this.pending = undefined;
    });
    this.pending = { workspaceId, report };
    return report;
  }
  private async build(workspaceId: WorkspaceId): Promise<DiagnosticsReport> {
    const sections = await this.read(workspaceId);
    const readiness = await this.readiness();
    const report = diagnosticsReportSchema.parse({
      product: "escalator",
      format: 1,
      release: this.versions.release,
      schemaVersion:
        Number.isSafeInteger(sections.schemaVersion) &&
        Number(sections.schemaVersion) >= 0
          ? sections.schemaVersion
          : null,
      contractVersion: this.versions.contractVersion,
      generatedAt: new Date(this.now()).toISOString(),
      setup: section("setup", sections.setup),
      configuration: section("configuration", sections.configuration),
      activity: section("activity", sections.activity),
      attention: section("attention", sections.attention),
      readiness,
      faults: this.faults.snapshot(),
    });
    this.cached = { workspaceId, at: this.now(), report };
    return report;
  }
  private async readiness(): Promise<DiagnosticsReport["readiness"]> {
    try {
      const health = await this.health.check();
      return { ready: health.ready, reasons: health.reasons };
    } catch {
      return null;
    }
  }
  private async read(workspaceId: WorkspaceId): Promise<DiagnosticsSections> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.reader.read(workspaceId, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Diagnostics read timed out"));
          }, readTimeoutMs);
        }),
      ]);
    } catch {
      return unavailable;
    } finally {
      clearTimeout(timer);
    }
  }
}
