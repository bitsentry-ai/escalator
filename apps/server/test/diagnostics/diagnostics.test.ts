import test from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { TRPCError } from "@trpc/server";
import {
  DiagnosticsUseCases,
  FaultRecorder,
  HealthDeployment,
  type FaultLine,
} from "@bitsentry-escalator/features/application";
import {
  faultPropertiesSchemas,
  workKindOf,
  workspaceIdSchema,
  type Role,
} from "@bitsentry-escalator/features/contracts";
import { diagnosticsRouter } from "../../src/features/diagnostics/diagnostics.router.js";
import { standalonePagingRuntime } from "../../src/features/paging/runtime.js";
import { requestFaultReporter } from "../../src/platform/trpc/request-faults.js";
import { appRouter } from "../../src/platform/trpc/router.js";
import { SecretKeyRing } from "../../src/platform/secrets/keyring.js";
import { retentionFixture } from "../retention/runtime-fixture.js";
import { routerContext } from "../trpc/router-context.js";

function caller(role: Role) {
  let reads = 0;
  const diagnostics = new DiagnosticsUseCases(
    {
      read: async () => {
        reads++;
        return {
          schemaVersion: 1,
          setup: null,
          configuration: null,
          activity: null,
          attention: null,
        };
      },
    },
    {
      check: async () => ({
        ready: true,
        reasons: [],
        databaseNow: null,
        schedulerMaxAgeMs: 0,
        lagMs: { jobs: null, outbox: null, paging: null },
      }),
    },
    new FaultRecorder({
      sink: () => {},
      release: "unknown",
      now: Date.now,
      root: "",
    }),
    { release: "unknown", contractVersion: 1 },
  );
  return {
    caller: diagnosticsRouter.createCaller(
      routerContext({ diagnostics }, { role }),
    ),
    reads: () => reads,
  };
}

test("administrators read the diagnostics report", async () => {
  const report = await caller("administrator").caller.report();
  assert.equal(report.product, "escalator");
  assert.deepEqual(report.readiness, { ready: true, reasons: [] });
});

test("responders and viewers are forbidden and nothing is read", async () => {
  for (const role of ["responder", "viewer"] as const) {
    const value = caller(role);
    await assert.rejects(value.caller.report(), { code: "FORBIDDEN" });
    assert.equal(value.reads(), 0);
  }
});

test("only internal request errors become faults, named by the router's own procedures", () => {
  const lines: FaultLine[] = [];
  const report = requestFaultReporter(
    new FaultRecorder({
      sink: (_level, line) => lines.push(line),
      release: "unknown",
      now: Date.now,
      root: "",
    }),
  );
  const cause = new Error("alice@example.com");
  report({ error: new TRPCError({ code: "NOT_FOUND" }), path: "services.get" });
  report({
    error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause }),
    path: "services.get",
  });
  report({
    error: new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause }),
    path: "made.up",
  });
  assert.deepEqual(
    lines.map((line) => line.procedure),
    ["services.get", "unknown"],
  );
  assert.equal(JSON.stringify(lines).includes("alice"), false);
  for (const path of Object.keys(appRouter._def.procedures))
    assert.equal(
      faultPropertiesSchemas["request.failed"].safeParse({ procedure: path })
        .success,
      true,
      path,
    );
});

test("every work kind the standalone runtime registers has its own fault label", async () => {
  const pool = {
    connect: async () => {
      throw new Error("unexpected connection");
    },
  } as unknown as Pool;
  const { runtime, handlers } = standalonePagingRuntime(
    pool,
    workspaceIdSchema.parse("local"),
    SecretKeyRing.parse({
      version: 1,
      activeKeyId: "test",
      keys: { test: Buffer.alloc(32, 1).toString("base64") },
    }),
    "https://example.test",
    () => {},
    retentionFixture(),
    undefined,
    undefined,
    new HealthDeployment({
      readinessTokenSha256: "a".repeat(64),
      watchdog: { secretId: "watchdog-secret", intervalSeconds: 60 },
    }),
  );
  const kinds = [
    ...handlers.job.keys(),
    ...handlers.outbox.keys(),
    "investigation.run",
    "rules.propose",
  ];
  assert.ok(kinds.some((kind) => kind.startsWith("health.watchdog.")));
  for (const kind of kinds) assert.notEqual(workKindOf(kind), "other", kind);
  await runtime.onModuleDestroy();
});
