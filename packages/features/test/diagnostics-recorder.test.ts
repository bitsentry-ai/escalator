import test from "node:test";
import assert from "node:assert/strict";
import {
  diagnosticsReportSchema,
  parseRelease,
  workKindOf,
  type FaultProperties,
} from "../src/contracts/index.js";
import {
  FaultRecorder,
  type FaultLevel,
  type FaultLine,
} from "../src/application/diagnostics/recorder.js";

function recorder(start = Date.parse("2026-12-01T00:00:00.000Z")) {
  const lines: [FaultLevel, FaultLine][] = [];
  let now = start;
  const faults = new FaultRecorder({
    sink: (level, line) => lines.push([level, line]),
    release: "1.2.3",
    now: () => now,
    root: "/srv/escalator",
  });
  return {
    faults,
    lines,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("each fault logs one line with closed properties, the release and a scrubbed error", () => {
  const { faults, lines } = recorder();
  faults.record(
    "job.attempt_failed",
    { work: "paging.send", queue: "outbox", cause: "threw" },
    new Error("alice@example.com"),
  );
  faults.record("loop.failed", { loop: "retention" });
  assert.deepEqual(lines, [
    [
      "warn",
      {
        fault: "job.attempt_failed",
        work: "paging.send",
        queue: "outbox",
        cause: "threw",
        release: "1.2.3",
        error: lines[0][1].error,
      },
    ],
    ["error", { fault: "loop.failed", loop: "retention", release: "1.2.3" }],
  ]);
  assert.equal(JSON.stringify(lines).includes("alice"), false);
});

test("lines are limited to one per subject per minute, with a suppressed count, while counts keep rising", () => {
  const { faults, lines, advance } = recorder();
  const failed = { work: "paging.step", queue: "job", rearmed: false } as const;
  for (let index = 0; index < 5; index++) faults.record("job.failed", failed);
  faults.record("job.failed", { ...failed, work: "metrics.poll" });
  assert.equal(lines.length, 2);
  advance(59_999);
  faults.record("job.failed", failed);
  assert.equal(lines.length, 2);
  advance(1);
  faults.record("job.failed", failed);
  assert.equal(lines.length, 3);
  assert.equal(lines[2][1].suppressed, 5);
  const snapshot = faults.snapshot();
  assert.equal(snapshot.counts["job.failed"], 8);
  assert.equal(snapshot.failedWork["paging.step"], 7);
  assert.equal(snapshot.failedWork["metrics.poll"], 1);
  assert.equal(snapshot.since, "2026-12-01T00:00:00.000Z");
});

test("unknown properties and throwing sinks never throw into the caller", () => {
  const { faults, lines } = recorder();
  faults.record("loop.failed", {
    loop: "secret",
  } as unknown as FaultProperties["loop.failed"]);
  faults.record("job.failed", {
    work: "paging.step",
    queue: "job",
    rearmed: false,
    id: "tok_live",
  } as unknown as FaultProperties["job.failed"]);
  assert.deepEqual(lines, []);
  const throwing = new FaultRecorder({
    sink: () => {
      throw new Error("disk full");
    },
    release: "unknown",
    now: () => 0,
    root: "",
  });
  assert.doesNotThrow(() => throwing.record("loop.failed", { loop: "job" }));
});

test("crashes are logged but not counted", () => {
  const { faults, lines } = recorder();
  faults.record("process.crashed", {}, new Error("x"));
  assert.equal(lines[0][0], "error");
  assert.equal(faults.snapshot().counts["process.crashed"], 0);
});

test("runner observations fold raw kinds and never log a watchdog hash", () => {
  const { faults, lines } = recorder();
  faults.observeWork({
    fault: "job.attempt_failed",
    kind: `health.watchdog.${"a".repeat(64)}`,
    queue: "job",
    cause: "timeout",
    error: new Error("Work attempt timed out"),
  });
  faults.observeWork({
    fault: "job.failed",
    kind: "custom.kind",
    queue: "job",
    rearmed: true,
  });
  assert.equal(lines[0][1].work, "health.watchdog");
  assert.equal(lines[1][1].work, "other");
  assert.equal(JSON.stringify(lines).includes("aaaaaaa"), false);
});

test("work kinds fold into the closed set", () => {
  assert.equal(workKindOf("paging.send"), "paging.send");
  assert.equal(workKindOf("health.watchdog"), "other");
  assert.equal(
    workKindOf(`health.watchdog.${"f".repeat(64)}`),
    "health.watchdog",
  );
  assert.equal(workKindOf("Paging.Send"), "other");
});

test("release accepts commit hashes and semver only", () => {
  for (const value of ["abc1234", "a".repeat(40), "1.2.3", "1.2.3-rc.1"])
    assert.equal(parseRelease(value), value);
  for (const value of [
    undefined,
    "",
    "ABC1234",
    "abc12",
    "a".repeat(41),
    "v1.2.3",
    "1.2",
    "main",
    "1.2.3 hunter2",
  ])
    assert.equal(parseRelease(value), "unknown");
});

const zeros = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
const channels = [
  "pushover",
  "webhook",
  "ntfy",
  "slack",
  "discord",
  "email",
] as const;
const report = {
  product: "escalator",
  format: 1,
  release: "unknown",
  schemaVersion: 1,
  contractVersion: 1,
  generatedAt: "2026-12-01T00:00:00.000Z",
  setup: null,
  configuration: {
    services: 1,
    environments: 1,
    responders: { administrator: 1, responder: 0, viewer: 0 },
    contactsByChannel: zeros(channels),
    schedules: 0,
    enabledPolicies: 0,
    signalSourcesByKind: zeros([
      "generic",
      "sentry",
      "glitchtip",
      "grafana",
      "probe",
      "heartbeat",
      "metrics",
    ]),
    probes: 0,
    heartbeats: 0,
    metricMonitors: 0,
    deployTargets: 0,
    investigationConfigured: false,
  },
  activity: null,
  attention: null,
  readiness: { ready: true, reasons: [] },
  faults: {
    since: "2026-12-01T00:00:00.000Z",
    counts: zeros([
      "job.attempt_failed",
      "job.failed",
      "loop.failed",
      "request.failed",
      "process.crashed",
    ]),
    failedWork: recorder().faults.snapshot().failedWork,
  },
};

test("the report schema rejects extra keys and free strings anywhere", () => {
  assert.equal(diagnosticsReportSchema.safeParse(report).success, true);
  const variants: unknown[] = [
    { ...report, note: "hunter2" },
    { ...report, release: "my laptop" },
    {
      ...report,
      configuration: { ...report.configuration, hostname: "db.internal" },
    },
    { ...report, configuration: { ...report.configuration, services: "1" } },
    {
      ...report,
      configuration: {
        ...report.configuration,
        contactsByChannel: {
          ...report.configuration.contactsByChannel,
          sms: 1,
        },
      },
    },
    { ...report, readiness: { ready: true, reasons: ["alice@example.com"] } },
    {
      ...report,
      faults: {
        ...report.faults,
        failedWork: { ...report.faults.failedWork, "custom.kind": 1 },
      },
    },
    { ...report, generatedAt: "yesterday" },
    { ...report, configuration: { ...report.configuration, services: -1 } },
  ];
  for (const variant of variants)
    assert.equal(diagnosticsReportSchema.safeParse(variant).success, false);
});
