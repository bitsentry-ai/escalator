import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  diagnosticsReportSchema,
  responderIdSchema,
  sharedRelease,
  sharedReportKeys,
  sharingEventSchemas,
  workspaceIdSchema,
  type DiagnosticsReport,
  type Role,
} from "../src/contracts/index.js";
import {
  buildSharingBatch,
  FaultBuffer,
  maxSharingBodyBytes,
  reportSharingState,
  ReportSharingStatus,
  type SharedFault,
} from "../src/application/diagnostics/sharing.js";
import type { FaultLine } from "../src/application/diagnostics/recorder.js";

const SNAPSHOT = {
  report: "schemaVersion contractVersion generatedAt",
  setup:
    "service environment channelCredential contact schedule enabledPolicy signalSourceOrMonitor firstIncident firstPageAccepted firstAcknowledgement",
  configuration:
    "services environments responders_administrator responders_responder responders_viewer contactsByChannel_pushover contactsByChannel_webhook contactsByChannel_ntfy contactsByChannel_slack contactsByChannel_discord contactsByChannel_email schedules enabledPolicies signalSourcesByKind_generic signalSourcesByKind_sentry signalSourcesByKind_glitchtip signalSourcesByKind_grafana signalSourcesByKind_probe signalSourcesByKind_heartbeat signalSourcesByKind_metrics probes heartbeats metricMonitors deployTargets investigationConfigured",
  activity:
    "windowDays incidentsOpened pagesByState_open pagesByState_exhausted pagesByState_acknowledged pagesByState_resolved attemptsByChannel_pushover_in_flight attemptsByChannel_pushover_accepted attemptsByChannel_pushover_failed attemptsByChannel_pushover_unknown attemptsByChannel_webhook_in_flight attemptsByChannel_webhook_accepted attemptsByChannel_webhook_failed attemptsByChannel_webhook_unknown attemptsByChannel_ntfy_in_flight attemptsByChannel_ntfy_accepted attemptsByChannel_ntfy_failed attemptsByChannel_ntfy_unknown attemptsByChannel_slack_in_flight attemptsByChannel_slack_accepted attemptsByChannel_slack_failed attemptsByChannel_slack_unknown attemptsByChannel_discord_in_flight attemptsByChannel_discord_accepted attemptsByChannel_discord_failed attemptsByChannel_discord_unknown attemptsByChannel_email_in_flight attemptsByChannel_email_accepted attemptsByChannel_email_failed attemptsByChannel_email_unknown stepsByDisposition_dispatch stepsByDisposition_skipped stepsByDisposition_uncovered timeToAcknowledge_under1m timeToAcknowledge_under5m timeToAcknowledge_under15m timeToAcknowledge_under1h timeToAcknowledge_over1h escalationDepth_one escalationDepth_two escalationDepth_threeOrMore lastIncident lastAcknowledgement",
  attention:
    "windowDays failedDeliveries_pushover_invalid_configuration failedDeliveries_pushover_secret_unavailable failedDeliveries_pushover_provider_rejected failedDeliveries_pushover_unknown failedDeliveries_webhook_invalid_configuration failedDeliveries_webhook_secret_unavailable failedDeliveries_webhook_provider_rejected failedDeliveries_webhook_unknown failedDeliveries_ntfy_invalid_configuration failedDeliveries_ntfy_secret_unavailable failedDeliveries_ntfy_provider_rejected failedDeliveries_ntfy_unknown failedDeliveries_slack_invalid_configuration failedDeliveries_slack_secret_unavailable failedDeliveries_slack_provider_rejected failedDeliveries_slack_unknown failedDeliveries_discord_invalid_configuration failedDeliveries_discord_secret_unavailable failedDeliveries_discord_provider_rejected failedDeliveries_discord_unknown failedDeliveries_email_invalid_configuration failedDeliveries_email_secret_unavailable failedDeliveries_email_provider_rejected failedDeliveries_email_unknown uncoveredSteps exhaustedPages failedWork_paging.step failedWork_paging.send failedWork_paging.receipt failedWork_paging.cancel failedWork_signal.process failedWork_signal.recover failedWork_probe.execute failedWork_heartbeat.deadline failedWork_metrics.poll failedWork_deployment.timeout failedWork_deployment.watch failedWork_deployment.watch-cadence failedWork_deployment.watch-probe-cadence failedWork_deployment.watch-cadence-restore failedWork_retention.sweep failedWork_rules.evaluate failedWork_rules.replay failedWork_rules.backtest failedWork_rules.proposal-evaluate failedWork_rules.propose failedWork_investigation.run failedWork_health.watchdog failedWork_other",
  readiness: "ready reasons",
  faults:
    "since counts_job.attempt_failed counts_job.failed counts_loop.failed counts_request.failed failedWork_paging.step failedWork_paging.send failedWork_paging.receipt failedWork_paging.cancel failedWork_signal.process failedWork_signal.recover failedWork_probe.execute failedWork_heartbeat.deadline failedWork_metrics.poll failedWork_deployment.timeout failedWork_deployment.watch failedWork_deployment.watch-cadence failedWork_deployment.watch-probe-cadence failedWork_deployment.watch-cadence-restore failedWork_retention.sweep failedWork_rules.evaluate failedWork_rules.replay failedWork_rules.backtest failedWork_rules.proposal-evaluate failedWork_rules.propose failedWork_investigation.run failedWork_health.watchdog failedWork_other",
};
const installId = "4f9c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
function largest(schema: z.core.$ZodType): unknown {
  if (schema instanceof z.ZodNullable) return largest(schema.unwrap());
  if (schema instanceof z.ZodObject)
    return Object.fromEntries(
      Object.entries(schema.shape).map(([key, value]) => [key, largest(value)]),
    );
  if (schema instanceof z.ZodRecord && schema.keyType instanceof z.ZodEnum)
    return Object.fromEntries(
      schema.keyType.options.map((key) => [key, largest(schema.valueType)]),
    );
  if (schema instanceof z.ZodArray && schema.element instanceof z.ZodEnum)
    return schema.element.options;
  if (schema instanceof z.ZodEnum)
    return schema.options.map(String).sort((a, b) => b.length - a.length)[0];
  if (schema instanceof z.ZodLiteral) return schema.value;
  if (schema instanceof z.ZodNumber) return Number.MAX_SAFE_INTEGER;
  if (schema instanceof z.ZodBoolean) return false;
  return "2026-12-01T00:00:00.000Z";
}
const biggest: DiagnosticsReport = diagnosticsReportSchema.parse({
  ...(largest(diagnosticsReportSchema) as object),
  release: "a".repeat(40),
});
const fullError = (index: number): FaultLine["error"] => ({
  name: `E${index}`.padEnd(64, "x"),
  code: "C".repeat(32),
  causes: Array.from({ length: 6 }, () => ({ name: "N".repeat(64) })),
  frames: Array.from({ length: 8 }, (_, frame) => ({
    function: `async ${"f".repeat(81)}`,
    file: `apps/${String(frame).padEnd(170, "a")}`,
    line: 9_999_999,
    column: 9_999_999,
  })),
});
const fullFault = (index: number): SharedFault => ({
  fault: "request.failed",
  subject: { procedure: `p${index}`.padEnd(64, "x") },
  count: Number.MAX_SAFE_INTEGER,
  error: fullError(index),
});
function batch(body: string | undefined) {
  assert.ok(body);
  return JSON.parse(body) as {
    api_key: string;
    batch: {
      event: string;
      distinct_id: string;
      properties: Record<string, unknown>;
    }[];
  };
}
const build = (faults: SharedFault[], dropped = 0, report = biggest) =>
  buildSharingBatch({
    token: "phc_test",
    installId,
    timestamp: "2026-12-02T00:00:00.000Z",
    report,
    faults,
    dropped,
  });

test("sharing is on only with a token and no opt-out", () => {
  const state = (telemetry?: string, doNotTrack?: string, token = "phc") =>
    reportSharingState({ token, telemetry, doNotTrack });
  assert.equal(state(), "on");
  assert.equal(state("on"), "on");
  assert.equal(state(undefined, ""), "on");
  assert.equal(state(undefined, "0"), "on");
  assert.equal(state(undefined, undefined, ""), "off");
  assert.equal(state("on", undefined, ""), "off");
  for (const telemetry of ["off", "", "ON", "of", "true", "1", " on"])
    assert.equal(state(telemetry), "off", telemetry);
  for (const doNotTrack of ["1", "true", "yes", " 0", "00"])
    assert.equal(state("on", doNotTrack), "off", doNotTrack);
});

test("shared releases are plain hashes, plain versions, unknown or custom", () => {
  assert.equal(sharedRelease("unknown"), "unknown");
  assert.equal(sharedRelease("1a2b3c4"), "1a2b3c4");
  assert.equal(sharedRelease("a".repeat(40)), "a".repeat(40));
  assert.equal(sharedRelease("1.2.3"), "1.2.3");
  assert.equal(sharedRelease("1.2.3-rc.1"), "custom");
});

test("the shared report keys are pinned so a schema change shows up in review", () => {
  const sections: Record<string, string[]> = {};
  for (const key of sharedReportKeys) {
    const at = key.indexOf("_");
    const section = at < 0 ? "report" : key.slice(0, at);
    (sections[section] ??= []).push(at < 0 ? key : key.slice(at + 1));
  }
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(sections).map(([key, value]) => [key, value.join(" ")]),
    ),
    SNAPSHOT,
  );
});

test("the report event carries flat keys and common properties, never the workspace", () => {
  const sent = batch(build([]));
  assert.equal(sent.api_key, "phc_test");
  assert.equal(sent.batch.length, 1);
  const [event] = sent.batch;
  assert.equal(event.event, "escalator_report");
  assert.equal(event.distinct_id, installId);
  assert.deepEqual(
    Object.keys(event.properties).sort(),
    [
      ...sharedReportKeys,
      "product",
      "format",
      "release",
      "$process_person_profile",
      "$geoip_disable",
      "faults_dropped",
    ].sort(),
  );
  assert.equal(event.properties.$process_person_profile, false);
  assert.equal(event.properties.$geoip_disable, true);
  const partial = batch(
    build([], 0, { ...biggest, release: "1.2.3-rc.1", setup: null }),
  ).batch[0].properties;
  assert.equal(partial.release, "custom");
  assert.equal("setup_service" in partial, false);
});

test("fault events keep four frames and drop what the registry refuses", () => {
  const bad: SharedFault = {
    fault: "loop.failed",
    subject: { loop: "made-up" },
    count: 1,
  };
  const sent = batch(build([fullFault(0), bad], 2, { ...biggest }));
  const [report, fault] = sent.batch;
  assert.equal(sent.batch.length, 2);
  assert.equal(report.properties.faults_dropped, 3);
  assert.equal(fault.event, "escalator_fault");
  assert.equal(fault.properties.fault, "request.failed");
  assert.equal((fault.properties.error_frames as string[]).length, 4);
  assert.equal((fault.properties.error_causes as string[]).length, 6);
});

test("a key outside the registry is refused in both events", () => {
  const leaking: SharedFault = {
    fault: "request.failed",
    subject: { procedure: "services.get", host: "db.internal" },
    count: 1,
  };
  const sent = batch(build([fullFault(0), leaking], 0, { ...biggest }));
  assert.equal(sent.batch.length, 2);
  assert.equal(sent.batch[0].properties.faults_dropped, 1);
  const [report, fault] = sent.batch;
  for (const [name, properties] of [
    ["escalator_report", report.properties],
    ["escalator_fault", fault.properties],
  ] as const) {
    assert.equal(sharingEventSchemas[name].safeParse(properties).success, true);
    for (const extra of ["host", "workspaceId", "message"])
      assert.equal(
        sharingEventSchemas[name].safeParse({ ...properties, [extra]: "acme" })
          .success,
        false,
        `${name} ${extra}`,
      );
  }
  assert.equal(
    build([], 0, { ...biggest, workspaceId: "acme" } as DiagnosticsReport),
    undefined,
  );
  assert.equal(
    build([], 0, {
      ...biggest,
      faults: { ...biggest.faults, host: "db.internal" },
    } as DiagnosticsReport),
    undefined,
  );
});

test("frames outside the code tree are refused", () => {
  const [, fault] = batch(build([fullFault(0)], 0, { ...biggest })).batch;
  for (const frame of [
    "https://internal.corp/api:1:2",
    "alice@host.local:1:2",
    "/home/alice/app.ts:1:2",
    "apps/../secret.ts:1:2",
  ])
    assert.equal(
      sharingEventSchemas.escalator_fault.safeParse({
        ...fault.properties,
        error_frames: [frame],
      }).success,
      false,
      frame,
    );
  for (const frame of [
    "node:internal/process/task_queues:95:5 processTicksAndRejections",
    "node_modules/pg/lib/client.js:10:2",
    "packages/features/dist/a.js:1:2 async run",
  ])
    assert.equal(
      sharingEventSchemas.escalator_fault.safeParse({
        ...fault.properties,
        error_frames: [frame],
      }).success,
      true,
      frame,
    );
});

test("the largest report with 20 full faults is trimmed to fit and keeps the report", () => {
  const faults = Array.from({ length: 20 }, (_, index) => fullFault(index));
  const body = build(faults);
  assert.ok(body);
  assert.ok(new TextEncoder().encode(body).length <= maxSharingBodyBytes);
  const sent = batch(body);
  assert.equal(sent.batch[0].event, "escalator_report");
  const kept = sent.batch.length - 1;
  assert.ok(kept >= 1 && kept < 20);
  assert.equal(sent.batch[0].properties.faults_dropped, 20 - kept);
});

test("the fault buffer counts repeats, keeps 20 distinct faults and empties on take", () => {
  const buffer = new FaultBuffer();
  const line = (procedure: string, suppressed?: number): FaultLine => ({
    fault: "request.failed",
    procedure,
    release: "unknown",
    error: {
      name: "TypeError",
      frames: [{ file: "apps/a.ts", line: 1, column: 2 }],
    },
    ...(suppressed ? { suppressed } : {}),
  });
  buffer.sink("error", line("services.get"));
  buffer.sink("error", line("services.get", 4));
  for (let index = 0; index < 25; index++)
    buffer.sink("error", line(`services.p${index}`));
  const taken = buffer.take();
  assert.equal(taken.faults.length, 20);
  assert.equal(taken.dropped, 6);
  assert.deepEqual(taken.faults[0], {
    fault: "request.failed",
    subject: { procedure: "services.get" },
    count: 6,
    error: line("services.get").error,
  });
  assert.deepEqual(buffer.take(), { faults: [], dropped: 0 });
});

test("sharing status is for administrators and has no install ID when off", async () => {
  const actor = (role: Role) => ({
    workspaceId: workspaceIdSchema.parse("local"),
    responderId: responderIdSchema.parse("owner"),
    role,
  });
  let reads = 0;
  const store = {
    installId: async () => {
      reads++;
      return installId;
    },
  };
  await assert.rejects(
    new ReportSharingStatus("on", store).status(actor("responder")),
    { code: "forbidden" },
  );
  assert.deepEqual(
    await new ReportSharingStatus("off", store).status(actor("administrator")),
    { sharing: "off", installId: null },
  );
  assert.equal(reads, 0);
  assert.deepEqual(
    await new ReportSharingStatus("on", store).status(actor("administrator")),
    { sharing: "on", installId },
  );
  const failing = {
    installId: () => Promise.reject(new Error("db down")),
  };
  assert.deepEqual(
    await new ReportSharingStatus("on", failing).status(actor("administrator")),
    { sharing: "on", installId: null },
  );
});
