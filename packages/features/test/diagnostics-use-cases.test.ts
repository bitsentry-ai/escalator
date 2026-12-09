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
  let now = Date.parse("2026-12-01T00:00:00.000Z");
  let reads = 0;
  let checks = 0;
  const faults = new FaultRecorder({
    sink: () => {},
    release: "abc1234",
    now: () => now,
    root: "",
  });
  const diagnostics = new DiagnosticsUseCases(
    {
      read: (scope) => {
        reads++;
        return read(scope);
      },
    },
    {
      check: async () => {
        checks++;
        return healthy;
      },
    },
    faults,
    { release: "abc1234", contractVersion: 1 },
    () => now,
  );
  return {
    diagnostics,
    reads: () => reads,
    checks: () => checks,
    advance: (ms: number) => {
      now += ms;
    },
  };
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

test("responders and viewers are forbidden before anything is read", async () => {
  const { diagnostics, reads, checks } = fixture();
  for (const role of ["responder", "viewer"] as const)
    await assert.rejects(diagnostics.report(actor(role)), {
      code: "forbidden",
    });
  assert.equal(reads() + checks(), 0);
});

test("concurrent callers share one read and the result is reused for 15 seconds", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { diagnostics, reads, advance } = fixture(async () => {
    await gate;
    return {
      schemaVersion: 1,
      setup,
      configuration: null,
      activity: null,
      attention: null,
    };
  });
  const first = diagnostics.report(actor("administrator"));
  const second = diagnostics.report(actor("administrator"));
  release();
  assert.equal(await first, await second);
  assert.equal(reads(), 1);
  advance(14_999);
  await diagnostics.report(actor("administrator"));
  assert.equal(reads(), 1);
  advance(1);
  await diagnostics.report(actor("administrator"));
  assert.equal(reads(), 2);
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
  const { diagnostics, reads } = fixture();
  await diagnostics.report(actor("administrator"));
  for (const role of ["responder", "viewer"] as const)
    await assert.rejects(diagnostics.report(actor(role)), {
      code: "forbidden",
    });
  assert.equal(reads(), 1);
});

test("a report cached for one workspace is never served for another", async () => {
  const other = workspaceIdSchema.parse("other");
  const { diagnostics, reads } = fixture(async (scope) => ({
    schemaVersion: 1,
    setup: { ...setup, schedule: scope === other },
    configuration: null,
    activity: null,
    attention: null,
  }));
  const first = await diagnostics.report(actor("administrator"));
  const second = await diagnostics.report(actor("administrator", other));
  assert.equal(reads(), 2);
  assert.notEqual(first, second);
  assert.equal(first.setup?.schedule, false);
  assert.equal(second.setup?.schedule, true);
});
