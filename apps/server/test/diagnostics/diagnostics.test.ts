import test from "node:test";
import assert from "node:assert/strict";
import { TRPCError } from "@trpc/server";
import {
  DiagnosticsUseCases,
  FaultRecorder,
  type FaultLine,
} from "@bitsentry-escalator/features/application";
import {
  faultPropertiesSchemas,
  type Role,
} from "@bitsentry-escalator/features/contracts";
import { diagnosticsRouter } from "../../src/features/diagnostics/diagnostics.router.js";
import { requestFaultReporter } from "../../src/platform/trpc/request-faults.js";
import { appRouter } from "../../src/platform/trpc/router.js";
import { routerContext } from "../trpc/router-context.js";

function caller(role: Role) {
  const diagnostics = new DiagnosticsUseCases(
    {
      read: async () => ({
        schemaVersion: 1,
        setup: null,
        configuration: null,
        activity: null,
        attention: null,
      }),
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
  return diagnosticsRouter.createCaller(
    routerContext({ diagnostics }, { role }),
  );
}

test("administrators read the diagnostics report", async () => {
  const report = await caller("administrator").report();
  assert.equal(report.product, "escalator");
  assert.deepEqual(report.readiness, { ready: true, reasons: [] });
});

test("responders and viewers are forbidden", async () => {
  for (const role of ["responder", "viewer"] as const)
    await assert.rejects(caller(role).report(), { code: "FORBIDDEN" });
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
