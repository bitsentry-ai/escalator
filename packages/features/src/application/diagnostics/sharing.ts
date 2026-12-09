import {
  diagnosticsReportSchema,
  diagnosticsSharingSchema,
  hasCapability,
  maxSharedFrames,
  sharedRelease,
  sharingEventSchemas,
  type Actor,
  type DiagnosticsReport,
  type DiagnosticsSharing,
  type FaultKind,
  type ReportSharingState,
  type SharingEventName,
} from "../../contracts/index.js";
import { DiagnosticsAccessError } from "./diagnostics.use-cases.js";
import type { FaultSink } from "./recorder.js";
import type { ScrubbedError } from "./scrub.js";

/** On only with a destination token and no opt-out. A value that is not exactly an
 * opt-in, such as a mistyped opt-out, turns sharing off. */
export function reportSharingState(input: {
  token: string;
  telemetry: string | undefined;
  doNotTrack: string | undefined;
}): ReportSharingState {
  if (!input.token) return "off";
  const { telemetry, doNotTrack } = input;
  if (doNotTrack !== undefined && doNotTrack !== "" && doNotTrack !== "0")
    return "off";
  return telemetry === undefined || telemetry === "on" ? "on" : "off";
}

/** Per-install state shared by every process of one Escalator database. */
export interface ReportSharingStore {
  installId(signal: AbortSignal): Promise<string | null>;
  /** Starts the grace period once; later calls change nothing. */
  arm(signal: AbortSignal): Promise<void>;
  /** The install ID when this process won today's send, otherwise null. */
  claim(signal: AbortSignal): Promise<string | null>;
}

export interface SharedFault {
  fault: FaultKind;
  subject: Record<string, unknown>;
  count: number;
  error?: ScrubbedError;
}
const maxSharedFaults = 20;
/** Distinct scrubbed faults since the last claim, for one process. */
export class FaultBuffer {
  private faults = new Map<string, SharedFault>();
  private dropped = 0;
  readonly sink: FaultSink = (_level, line) => {
    const { fault, release: _release, error, suppressed, ...subject } = line;
    const frame = error?.frames?.[0];
    const key = JSON.stringify([
      fault,
      subject,
      error?.name ?? null,
      frame ? [frame.file, frame.line, frame.column] : null,
    ]);
    const seen = 1 + (typeof suppressed === "number" ? suppressed : 0);
    const existing = this.faults.get(key);
    if (existing) existing.count += seen;
    else if (this.faults.size < maxSharedFaults)
      this.faults.set(key, {
        fault,
        subject,
        count: seen,
        ...(error ? { error } : {}),
      });
    else this.dropped++;
  };
  /** Returns the buffered faults and empties the buffer. */
  take(): { faults: SharedFault[]; dropped: number } {
    const taken = { faults: [...this.faults.values()], dropped: this.dropped };
    this.faults = new Map();
    this.dropped = 0;
    return taken;
  }
}

function flatten(
  value: unknown,
  prefix: string,
  into: Record<string, unknown>,
): Record<string, unknown> {
  if (value === null) return into;
  if (typeof value === "object" && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value))
      flatten(item, prefix ? `${prefix}_${key}` : key, into);
  } else into[prefix] = value;
  return into;
}
function faultProperties(fault: SharedFault) {
  const { error } = fault;
  return {
    ...fault.subject,
    fault: fault.fault,
    count: fault.count,
    error_name: error?.name,
    error_code: error?.code,
    error_causes: (error?.causes ?? []).map((cause) => cause.name),
    error_frames: (error?.frames ?? [])
      .slice(0, maxSharedFrames)
      .map(
        (frame) =>
          `${frame.file}:${frame.line}:${frame.column}${frame.function ? ` ${frame.function}` : ""}`,
      ),
  };
}
export const maxSharingBodyBytes = 14_000;
/** The request body, or undefined when the report itself cannot be shared. Events that
 * fail the registry are left out, and faults are dropped from the end until the body fits. */
export function buildSharingBatch(input: {
  token: string;
  installId: string;
  timestamp: string;
  report: DiagnosticsReport;
  faults: readonly SharedFault[];
  dropped: number;
}): string | undefined {
  const checked = diagnosticsReportSchema.safeParse(input.report);
  if (!checked.success) return undefined;
  const report = checked.data;
  const common = {
    product: report.product,
    format: report.format,
    release: sharedRelease(report.release),
    $process_person_profile: false,
    $geoip_disable: true,
  };
  const event = (name: SharingEventName, properties: object) => {
    const parsed = sharingEventSchemas[name].safeParse(properties);
    return parsed.success
      ? {
          event: name,
          distinct_id: input.installId,
          timestamp: input.timestamp,
          properties: parsed.data,
        }
      : undefined;
  };
  const faults = input.faults
    .map((fault) =>
      event("escalator_fault", { ...faultProperties(fault), ...common }),
    )
    .filter((item) => item !== undefined);
  let dropped = input.dropped + input.faults.length - faults.length;
  const flat = flatten(report, "", {});
  for (;;) {
    const summary = event("escalator_report", {
      ...flat,
      ...common,
      faults_dropped: dropped,
    });
    if (!summary) return undefined;
    const body = JSON.stringify({
      api_key: input.token,
      batch: [summary, ...faults],
    });
    if (new TextEncoder().encode(body).length <= maxSharingBodyBytes)
      return body;
    if (!faults.length) return undefined;
    faults.pop();
    dropped++;
  }
}

/** What an administrator sees about sharing on the Diagnostics screen. */
export class ReportSharingStatus {
  constructor(
    private readonly sharing: ReportSharingState,
    private readonly store: Pick<ReportSharingStore, "installId">,
  ) {}
  async status(actor: Actor): Promise<DiagnosticsSharing> {
    if (!hasCapability(actor.role, "audit:read"))
      throw new DiagnosticsAccessError("forbidden");
    if (this.sharing === "off") return { sharing: "off", installId: null };
    const installId = await this.store
      .installId(AbortSignal.timeout(3000))
      .catch(() => null);
    const parsed = diagnosticsSharingSchema.safeParse({
      sharing: "on",
      installId,
    });
    return parsed.success ? parsed.data : { sharing: "on", installId: null };
  }
}
