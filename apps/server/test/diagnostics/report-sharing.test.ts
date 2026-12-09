import test from "node:test";
import assert from "node:assert/strict";
import {
  FaultBuffer,
  ReportSharingStatus,
} from "@bitsentry-escalator/features/application";
import {
  countedFaultKindSchema,
  diagnosticsReportSchema,
  workKindSchema,
  type DiagnosticsReport,
  type ReportSharingState,
} from "@bitsentry-escalator/features/contracts";
import { diagnosticsRouter } from "../../src/features/diagnostics/diagnostics.router.js";
import {
  ReportSharingLoop,
  sharingNotice,
} from "../../src/platform/diagnostics/report-sharing.loop.js";
import { processFaults } from "../../src/platform/diagnostics/faults.js";
import { routerContext } from "../trpc/router-context.js";

const zeros = (keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, 0]));
const installId = "4f9c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
const report: DiagnosticsReport = diagnosticsReportSchema.parse({
  product: "escalator",
  format: 1,
  release: "unknown",
  schemaVersion: 1,
  contractVersion: 1,
  generatedAt: "2026-12-01T00:00:00.000Z",
  setup: null,
  configuration: null,
  activity: null,
  attention: null,
  readiness: null,
  faults: {
    since: "2026-12-01T00:00:00.000Z",
    counts: zeros(countedFaultKindSchema.options),
    failedWork: zeros(workKindSchema.options),
  },
});
type Send = (request: { signal: AbortSignal }) => Promise<{ status: number }>;
function harness(
  sharing: ReportSharingState = "on",
  send: Send = async () => ({ status: 200 }),
) {
  const calls: string[] = [];
  const requests: { url: string; headers: object; body?: string }[] = [];
  const logs: string[] = [];
  const warnings: string[] = [];
  const store = { armedAt: 0, claims: [] as (string | null)[] };
  const fail = { arm: false, report: false };
  let clock = 1;
  const faults = new FaultBuffer();
  const loop = new ReportSharingLoop({
    sharing,
    destination: { host: "https://sharing.test", token: "phc_test" },
    store: {
      installId: async () => installId,
      arm: async () => {
        calls.push("arm");
        if (fail.arm) throw new Error("permission denied for acme");
        store.armedAt ||= clock++;
      },
      claim: async () => {
        calls.push("claim");
        return store.claims.shift() ?? null;
      },
    },
    transport: {
      send: async (request) => {
        requests.push(request);
        calls.push("send");
        return { ...(await send(request)), body: "" };
      },
    },
    report: async () => {
      calls.push("report");
      if (fail.report) throw new Error("report read failed for acme");
      return report;
    },
    faults,
    log: (message) => logs.push(message),
    warn: (message) => warnings.push(message),
    now: () => Date.parse("2026-12-02T00:00:00.000Z"),
  });
  return { loop, calls, requests, logs, warnings, store, faults, fail };
}

test("with sharing off nothing is scheduled, read, written or sent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { loop, calls, logs } = harness("off");
  loop.onApplicationBootstrap();
  t.mock.timers.tick(48 * 3_600_000);
  await loop.tick();
  await loop.onModuleDestroy();
  assert.deepEqual(calls, []);
  assert.deepEqual(logs, []);
});

test("startup logs one notice and the first tick comes a few minutes later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { loop, calls, logs } = harness();
  loop.onApplicationBootstrap();
  assert.deepEqual(logs, [sharingNotice]);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(5 * 60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["arm", "claim"]);
  await loop.onModuleDestroy();
});

test("arming happens once and nothing is sent until a claim returns a row", async () => {
  const { loop, calls, requests, store } = harness();
  await loop.tick();
  await loop.tick();
  assert.equal(store.armedAt, 1);
  assert.deepEqual(calls, ["arm", "claim", "arm", "claim"]);
  assert.equal(requests.length, 0);
});

test("one claim sends one batch and empties the fault buffer", async () => {
  const { loop, calls, requests, store, faults } = harness();
  faults.sink("error", {
    fault: "loop.failed",
    loop: "job",
    release: "unknown",
  });
  store.claims.push(installId);
  await loop.tick();
  await loop.tick();
  assert.deepEqual(calls, ["arm", "claim", "report", "send", "arm", "claim"]);
  const [request] = requests;
  assert.equal(request.url, "https://sharing.test/batch/");
  assert.deepEqual(request.headers, { "content-type": "application/json" });
  const body = JSON.parse(request.body ?? "");
  assert.deepEqual(
    body.batch.map((event: { event: string }) => event.event),
    ["escalator_report", "escalator_fault"],
  );
  assert.equal(body.batch[0].distinct_id, installId);
  assert.deepEqual(faults.take(), { faults: [], dropped: 0 });
});

test("a failed send is swallowed, logged once and not retried", async () => {
  for (const send of [
    async () => ({ status: 503 }),
    () => Promise.reject(new Error("https://secret.example/token")),
  ]) {
    const { loop, requests, store, warnings } = harness("on", send);
    const before = JSON.stringify(processFaults.snapshot());
    store.claims.push(installId);
    await loop.tick();
    await loop.tick();
    assert.equal(JSON.stringify(processFaults.snapshot()), before);
    assert.equal(requests.length, 1);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^Report sharing send failed: /);
    assert.equal(warnings[0].includes("secret"), false);
  }
});

test("unreadable sharing state warns once and sends nothing", async () => {
  const { loop, calls, requests, warnings, fail } = harness();
  fail.arm = true;
  await loop.tick();
  await loop.tick();
  assert.deepEqual(calls, ["arm", "arm"]);
  assert.equal(requests.length, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /runtime-grants\.sql/);
  assert.equal(warnings[0].includes("acme"), false);
});

test("a won claim with no report warns and sends nothing", async () => {
  const { loop, requests, store, warnings, fail } = harness();
  fail.report = true;
  store.claims.push(installId);
  await loop.tick();
  assert.equal(requests.length, 0);
  assert.deepEqual(warnings, ["Report sharing skipped: report unavailable"]);
});

test("overlapping ticks share one run and send once", async () => {
  const { loop, requests, store } = harness();
  store.claims.push(installId, installId);
  await Promise.all([loop.tick(), loop.tick(), loop.tick()]);
  assert.equal(requests.length, 1);
});

test("stopping aborts a send in flight and waits for it", async () => {
  let aborted = false;
  const { loop, store, warnings } = harness(
    "on",
    ({ signal }) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        }),
      ),
  );
  store.claims.push(installId);
  const tick = loop.tick();
  await new Promise((resolve) => setImmediate(resolve));
  await loop.onModuleDestroy();
  assert.equal(aborted, true);
  await tick;
  assert.deepEqual(warnings, []);
});

test("diagnostics.sharing is forbidden without audit:read and has no ID when off", async () => {
  const sharing = (state: ReportSharingState) =>
    new ReportSharingStatus(state, { installId: async () => installId });
  await assert.rejects(
    diagnosticsRouter
      .createCaller(
        routerContext({ sharing: sharing("on") }, { role: "responder" }),
      )
      .sharing(),
    { code: "FORBIDDEN" },
  );
  assert.deepEqual(
    await diagnosticsRouter
      .createCaller(routerContext({ sharing: sharing("off") }))
      .sharing(),
    { sharing: "off", installId: null },
  );
  assert.deepEqual(
    await diagnosticsRouter
      .createCaller(routerContext({ sharing: sharing("on") }))
      .sharing(),
    { sharing: "on", installId },
  );
});
