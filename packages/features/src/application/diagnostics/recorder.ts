import {
  faultKindSchema,
  faultPropertiesSchemas,
  workKindOf,
  workKindSchema,
  type DiagnosticsFaults,
  type FaultKind,
  type FaultProperties,
  type Release,
  type WorkKind,
} from "../../contracts/index.js";
import type { WorkFault } from "../jobs/runner.js";
import { scrubError, type ScrubbedError } from "./scrub.js";

export type FaultLine = {
  fault: FaultKind;
  release: Release;
  error?: ScrubbedError;
  suppressed?: number;
} & Record<string, unknown>;
export type FaultLevel = "warn" | "error";
export type FaultSink = (level: FaultLevel, line: FaultLine) => void;
export interface FaultRecorderOptions {
  sink: FaultSink;
  release: Release;
  now(): number;
  /** Absolute app root; frames outside it and outside `node_modules` are dropped. */
  root: string;
}
const lineIntervalMs = 60_000;
const maxSubjects = 512;
function subjectOf(properties: Record<string, unknown>): string {
  const subject =
    properties.work ?? properties.loop ?? properties.procedure ?? "";
  return typeof subject === "string" ? subject : "";
}
/** One per process. Counts are in memory since start; log lines are rate limited per subject. */
export class FaultRecorder {
  private readonly startedAt: string;
  private readonly counts = new Map<FaultKind, number>();
  private readonly subjects = new Map<
    string,
    { count: number; loggedAt: number; suppressed: number }
  >();
  constructor(private readonly options: FaultRecorderOptions) {
    this.startedAt = new Date(options.now()).toISOString();
  }
  /** Never throws. Properties outside the registry are dropped without a line. */
  record<K extends FaultKind>(
    kind: K,
    properties: FaultProperties[K],
    error?: unknown,
  ): void {
    try {
      const parsed = faultPropertiesSchemas[kind].safeParse(properties);
      if (!parsed.success) return;
      const fields: Record<string, unknown> = parsed.data;
      const key = `${kind}:${subjectOf(fields)}`;
      const now = this.options.now();
      const state = this.track(kind, key, now);
      if (now - state.loggedAt < lineIntervalMs && now >= state.loggedAt) {
        state.suppressed++;
        return;
      }
      const suppressed = state.suppressed;
      state.loggedAt = now;
      state.suppressed = 0;
      this.options.sink(kind === "job.attempt_failed" ? "warn" : "error", {
        fault: kind,
        ...fields,
        release: this.options.release,
        ...(error === undefined
          ? {}
          : { error: scrubError(error, this.options.root) }),
        ...(suppressed ? { suppressed } : {}),
      });
    } catch {
      /* Reporting a fault must never become a fault. */
    }
  }
  /** Maps a runner observation onto the registry; a raw kind never reaches the log. */
  observeWork(fault: WorkFault): void {
    const work = workKindOf(fault.kind);
    if (fault.fault === "job.failed")
      this.record("job.failed", {
        work,
        queue: fault.queue,
        rearmed: fault.rearmed,
      });
    else
      this.record(
        "job.attempt_failed",
        { work, queue: fault.queue, cause: fault.cause },
        fault.error,
      );
  }
  snapshot(): DiagnosticsFaults {
    const failedWork = Object.fromEntries(
      workKindSchema.options.map((work) => [
        work,
        this.subjects.get(`job.failed:${work}`)?.count ?? 0,
      ]),
    ) as Record<WorkKind, number>;
    const counts = Object.fromEntries(
      faultKindSchema.options.map((kind) => [kind, this.counts.get(kind) ?? 0]),
    ) as Record<FaultKind, number>;
    return { since: this.startedAt, counts, failedWork };
  }
  private track(kind: FaultKind, key: string, now: number) {
    const tracked =
      this.subjects.has(key) || this.subjects.size < maxSubjects
        ? key
        : `${kind}:overflow`;
    let state = this.subjects.get(tracked);
    if (!state) {
      state = { count: 0, loggedAt: now - lineIntervalMs, suppressed: 0 };
      this.subjects.set(tracked, state);
    }
    if (kind !== "process.crashed") {
      this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
      state.count++;
    }
    return state;
  }
}
