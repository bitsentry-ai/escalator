import { z } from "zod";
import { utcTimestampSchema } from "./entities.js";
import { pagingChannelSchema } from "./contact.js";
import { signalSourceKindSchema } from "./signal.js";

export const faultKindSchema = z.enum([
  "job.attempt_failed",
  "job.failed",
  "loop.failed",
  "request.failed",
  "process.crashed",
]);
export type FaultKind = z.infer<typeof faultKindSchema>;
/** Fault kinds counted since start. A crash stops the process, so it is only logged. */
export const countedFaultKindSchema = faultKindSchema.exclude([
  "process.crashed",
]);
export type CountedFaultKind = z.infer<typeof countedFaultKindSchema>;

/** Every job and outbox kind the standalone runtime registers, plus two catch-alls. */
export const workKindSchema = z.enum([
  "paging.step",
  "paging.send",
  "paging.receipt",
  "paging.cancel",
  "signal.process",
  "signal.recover",
  "probe.execute",
  "heartbeat.deadline",
  "metrics.poll",
  "deployment.timeout",
  "deployment.watch",
  "deployment.watch-cadence",
  "deployment.watch-probe-cadence",
  "deployment.watch-cadence-restore",
  "retention.sweep",
  "rules.evaluate",
  "rules.replay",
  "rules.backtest",
  "rules.proposal-evaluate",
  "rules.propose",
  "investigation.run",
  "health.watchdog",
  "other",
]);
export type WorkKind = z.infer<typeof workKindSchema>;
const watchdogPrefix = "health.watchdog.";
/** Folds a stored kind into the closed set; a watchdog's scoped hash never survives. */
export function workKindOf(kind: string): WorkKind {
  if (kind.startsWith(watchdogPrefix)) return "health.watchdog";
  const parsed = workKindSchema.safeParse(kind);
  return parsed.success && parsed.data !== "health.watchdog"
    ? parsed.data
    : "other";
}

export const faultLoopSchema = z.enum([
  "job",
  "outbox",
  "watchdog",
  "retention",
  "investigation",
  "rule_proposals",
]);
export type FaultLoop = z.infer<typeof faultLoopSchema>;
const queueSchema = z.enum(["job", "outbox"]);
/** A procedure path from the host's own router, an HTTP route label, or `unknown`. */
const procedureSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9]{0,63}(?:\.[A-Za-z][A-Za-z0-9]{0,63}){0,3}$/);
export const faultPropertiesSchemas = {
  "job.attempt_failed": z.strictObject({
    work: workKindSchema,
    queue: queueSchema,
    cause: z.enum(["threw", "timeout"]),
  }),
  "job.failed": z.strictObject({
    work: workKindSchema,
    queue: queueSchema,
    rearmed: z.boolean(),
  }),
  "loop.failed": z.strictObject({ loop: faultLoopSchema }),
  "request.failed": z.strictObject({ procedure: procedureSchema }),
  "process.crashed": z.strictObject({}),
} as const satisfies Record<FaultKind, z.ZodType>;
export type FaultProperties = {
  [K in FaultKind]: z.infer<(typeof faultPropertiesSchemas)[K]>;
};

const releasePattern =
  /^(?:[0-9a-f]{7,40}|\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,39})?)$/;
export const releaseSchema = z.union([
  z.literal("unknown"),
  z.string().regex(releasePattern),
]);
export type Release = z.infer<typeof releaseSchema>;
/** A short or full commit hash, or a semver with an optional prerelease.
 * Anything else is `unknown`. */
export function parseRelease(value: unknown): Release {
  return typeof value === "string" && releasePattern.test(value)
    ? value
    : "unknown";
}

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const countsOf = <T extends z.ZodEnum>(keys: T) => z.record(keys, count);
export const healthReasonSchema = z.enum([
  "database_unavailable",
  "scheduler_unavailable",
  "scheduler_stalled",
  "paging_overdue",
  "jobs_overdue",
  "outbox_overdue",
]);
export const recencySchema = z.enum(["none", "day", "week", "month", "older"]);

/** The setup checklist, in the order an operator completes it. */
export const setupMilestones = [
  "service",
  "environment",
  "channelCredential",
  "contact",
  "schedule",
  "enabledPolicy",
  "signalSourceOrMonitor",
  "firstIncident",
  "firstPageAccepted",
  "firstAcknowledgement",
] as const satisfies readonly (keyof DiagnosticsSetup)[];
const setupSchema = z.strictObject({
  service: z.boolean(),
  environment: z.boolean(),
  channelCredential: z.boolean(),
  contact: z.boolean(),
  schedule: z.boolean(),
  enabledPolicy: z.boolean(),
  signalSourceOrMonitor: z.boolean(),
  firstIncident: z.boolean(),
  firstPageAccepted: z.boolean(),
  firstAcknowledgement: z.boolean(),
});
/** Enabled and active records only, where the model has such a flag. */
const configurationSchema = z.strictObject({
  services: count,
  environments: count,
  responders: z.strictObject({
    administrator: count,
    responder: count,
    viewer: count,
  }),
  contactsByChannel: countsOf(pagingChannelSchema),
  schedules: count,
  enabledPolicies: count,
  signalSourcesByKind: countsOf(signalSourceKindSchema),
  probes: count,
  heartbeats: count,
  metricMonitors: count,
  deployTargets: count,
  investigationConfigured: z.boolean(),
});
const attemptOutcomeSchema = z.enum([
  "in_flight",
  "accepted",
  "failed",
  "unknown",
]);
const activitySchema = z.strictObject({
  windowDays: z.literal(30),
  incidentsOpened: count,
  pagesByState: countsOf(
    z.enum(["open", "exhausted", "acknowledged", "resolved"]),
  ),
  attemptsByChannel: z.record(
    pagingChannelSchema,
    countsOf(attemptOutcomeSchema),
  ),
  stepsByDisposition: countsOf(z.enum(["dispatch", "skipped", "uncovered"])),
  timeToAcknowledge: z.strictObject({
    under1m: count,
    under5m: count,
    under15m: count,
    under1h: count,
    over1h: count,
  }),
  /** Pages counted by how many steps dispatched to someone. */
  escalationDepth: z.strictObject({
    one: count,
    two: count,
    threeOrMore: count,
  }),
  lastIncident: recencySchema,
  lastAcknowledgement: recencySchema,
});
export const deliveryFailureSchema = z.enum([
  "invalid_configuration",
  "secret_unavailable",
  "provider_rejected",
  "unknown",
]);
const attentionSchema = z.strictObject({
  windowDays: z.literal(7),
  /** Deliveries whose latest attempt failed or has an unknown outcome. */
  failedDeliveries: z.record(
    pagingChannelSchema,
    countsOf(deliveryFailureSchema),
  ),
  uncoveredSteps: count,
  exhaustedPages: count,
  /** Jobs and outbox items that ended in the failed state. */
  failedWork: countsOf(workKindSchema),
});
const faultsSchema = z.strictObject({
  since: utcTimestampSchema,
  counts: countsOf(countedFaultKindSchema),
  failedWork: countsOf(workKindSchema),
});
/** A local, copyable summary: counts, flags, timestamps and closed enums only. A section is
 * null when its read failed or timed out. */
export const diagnosticsReportSchema = z.strictObject({
  product: z.literal("escalator"),
  format: z.literal(1),
  release: releaseSchema,
  schemaVersion: count.nullable(),
  contractVersion: count,
  generatedAt: utcTimestampSchema,
  setup: setupSchema.nullable(),
  configuration: configurationSchema.nullable(),
  activity: activitySchema.nullable(),
  attention: attentionSchema.nullable(),
  readiness: z
    .strictObject({
      ready: z.boolean(),
      reasons: z.array(healthReasonSchema).max(6),
    })
    .nullable(),
  faults: faultsSchema,
});
export type DiagnosticsReport = z.infer<typeof diagnosticsReportSchema>;
export type DiagnosticsSetup = z.infer<typeof setupSchema>;
export type DiagnosticsConfiguration = z.infer<typeof configurationSchema>;
export type DiagnosticsActivity = z.infer<typeof activitySchema>;
export type DiagnosticsAttention = z.infer<typeof attentionSchema>;
export type DiagnosticsFaults = z.infer<typeof faultsSchema>;
export const diagnosticsSectionSchemas = {
  setup: setupSchema,
  configuration: configurationSchema,
  activity: activitySchema,
  attention: attentionSchema,
} as const;
