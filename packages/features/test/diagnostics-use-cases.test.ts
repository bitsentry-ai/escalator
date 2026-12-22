import test from "node:test";
import assert from "node:assert/strict";
import {
  responderIdSchema,
  workspaceIdSchema,
  type Actor,
  type Role,
  type WorkspaceId,
} from "../src/contracts/index.js";
import {
  DiagnosticsUseCases,
  type DiagnosticsSections,
} from "../src/application/diagnostics/diagnostics.use-cases.js";
import { FaultRecorder } from "../src/application/diagnostics/recorder.js";
import type { OperationalHealth } from "../src/application/health/health.js";

const workspaceId = workspaceIdSchema.parse("local");
const actor = (role: Role, scope = workspaceId): Actor => ({
  workspaceId: scope,
  responderId: responderIdSchema.parse("owner"),
  role,
});
const setup = {
  service: true,
  environment: true,
  channelCredential: true,
  contact: true,
  schedule: false,
  enabledPolicy: false,
  signalSourceOrMonitor: false,
  firstIncident: false,
  firstPageAccepted: false,
  firstAcknowledgement: false,
};
const healthy: OperationalHealth = {
  ready: false,
  reasons: ["paging_overdue"],
  databaseNow: "2026-12-01T00:00:00.000Z",
  schedulerMaxAgeMs: 10,
  lagMs: { jobs: null, outbox: null, paging: 70000 },
};
function fixture(
  read: (scope: WorkspaceId) => Promise<DiagnosticsSections> = async () => ({
    schemaVersion: 1,
    setup,
    configuration: null,
    activity: { hostname: "db.internal" },
    attention: null,
  }),
) {
  const now = Date.parse("2026-12-01T00:00:00.000Z");
  const faults = new FaultRecorder({
    sink: () => {},
    release: "abc1234",
    now: () => now,
    root: "",
  });
  const diagnostics = new DiagnosticsUseCases(
    { read },
    { check: async () => healthy },
    faults,
    { release: "abc1234", contractVersion: 1 },
    () => now,
  );
  return { diagnostics };
}

test("administrators get a report; a malformed section comes back null", async () => {
  const { diagnostics } = fixture();
  const report = await diagnostics.report(actor("administrator"));
  assert.equal(report.product, "escalator");
  assert.equal(report.release, "abc1234");
  assert.equal(report.schemaVersion, 1);
  assert.deepEqual(report.setup, setup);
  assert.equal(report.activity, null);
  assert.deepEqual(report.readiness, {
    ready: false,
    reasons: ["paging_overdue"],
  });
  assert.equal(report.faults.counts["job.failed"], 0);
  assert.equal(JSON.stringify(report).includes("db.internal"), false);
});

test("responders and viewers are forbidden", async () => {
  const { diagnostics } = fixture();
  for (const role of ["responder", "viewer"] as const)
    await assert.rejects(diagnostics.report(actor(role)), {
      code: "forbidden",
    });
});

test("a failed database read still reports readiness and faults", async () => {
  const { diagnostics } = fixture(async () => {
    throw new Error("connection refused");
  });
  const report = await diagnostics.report(actor("administrator"));
  assert.equal(report.schemaVersion, null);
  assert.equal(report.setup, null);
  assert.equal(report.configuration, null);
  assert.deepEqual(report.readiness?.reasons, ["paging_overdue"]);
  assert.equal(report.faults.since, "2026-12-01T00:00:00.000Z");
});

test("a cached report is never served to a responder or viewer", async () => {
  const { diagnostics } = fixture();
  await diagnostics.report(actor("administrator"));
  for (const role of ["responder", "viewer"] as const)
    await assert.rejects(diagnostics.report(actor(role)), {
      code: "forbidden",
    });
});

test("a report cached for one workspace is never served for another", async () => {
  const other = workspaceIdSchema.parse("other");
  const { diagnostics } = fixture(async (scope) => ({
    schemaVersion: 1,
    setup: { ...setup, schedule: scope === other },
    configuration: null,
    activity: null,
    attention: null,
  }));
  const first = await diagnostics.report(actor("administrator"));
  const second = await diagnostics.report(actor("administrator", other));
  assert.notEqual(first, second);
  assert.equal(first.setup?.schedule, false);
  assert.equal(second.setup?.schedule, true);
});
