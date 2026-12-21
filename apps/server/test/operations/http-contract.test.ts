import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { createStandaloneAppHost } from "../../src/main.js";
import type { HttpControllers } from "../../src/platform/http/routes.js";
import { mountStaticWeb } from "../../src/platform/http/static-web.js";
import { OperationalHealthController } from "../../src/platform/health/health.controller.js";
import { EscalatorAcknowledgementController } from "../../src/platform/http/ack/ack.controller.js";
import { SignalIngestController } from "../../src/platform/http/ingest/ingest.controller.js";
import { ProviderIngestController } from "../../src/platform/http/ingest/provider.controller.js";
import { HeartbeatIngestController } from "../../src/features/heartbeats/heartbeat.controller.js";
import { DeploymentController } from "../../src/features/deploy/deploy.controller.js";
import { DeploymentWatchController } from "../../src/features/deploy/watch.controller.js";
import { workspaceIdSchema } from "@bitsentry-escalator/features/contracts";

function makeControllers(overrides?: {
  throwOnIngest?: boolean;
}): HttpControllers {
  const scope = workspaceIdSchema.parse("http-contract");
  return {
    health: new OperationalHealthController(
      {
        readiness: async () => ({ status: 200, body: { ready: true } }),
      } as never,
      { workspaceId: scope },
    ),
    ingest: new SignalIngestController({
      accept: async () => {
        if (overrides?.throwOnIngest)
          throw new Error("secret-stack-detail-do-not-leak");
        return { status: 202, body: { accepted: true } };
      },
    } as never),
    providerIngest: new ProviderIngestController({
      accept: async () => ({ status: 202, body: { accepted: true } }),
    } as never),
    heartbeats: new HeartbeatIngestController({
      accept: async () => ({ status: 202, body: { accepted: true } }),
    } as never),
    deployments: new DeploymentController({
      start: async () => ({ status: 201, body: { started: true } }),
      finish: async () => ({ status: 200, body: { finished: true } }),
      preflight: async () => ({ status: 200, body: { ok: true } }),
    } as never),
    deploymentWatch: new DeploymentWatchController({
      read: async () => ({ status: 200, body: { state: "active" } }),
    } as never),
    ack: new EscalatorAcknowledgementController({
      execute: async (method: string, ws: string) => ({ method, ws }),
    } as never),
  };
}

test("direct Express host preserves Nest HTTP status codes, JSON 404/500 bodies, and static web order", async () => {
  const webDir = mkdtempSync(join(tmpdir(), "escalator-http-contract-"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>UI</title>");
  const app = express();
  app.use("/v1/ingest", (req, _res, next) => {
    req.body = Buffer.from("{}");
    next();
  });
  const host = createStandaloneAppHost(
    app,
    makeControllers({ throwOnIngest: true }),
    { bootstraps: [], destroys: [], shutdowns: [] },
  );
  await mountStaticWeb(host.express, webDir);
  const server = await host.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const live = await fetch(`${base}/health/live`);
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { live: true });

    const ackGet = await fetch(`${base}/ack/ws-1/state`);
    assert.equal(ackGet.status, 200);
    assert.deepEqual(await ackGet.json(), { method: "GET", ws: "ws-1" });

    const ackPost = await fetch(`${base}/ack/ws-1/state`, { method: "POST" });
    assert.equal(ackPost.status, 201);
    assert.deepEqual(await ackPost.json(), { method: "POST", ws: "ws-1" });

    const miss = await fetch(`${base}/v1/does-not-exist`, { method: "POST" });
    assert.equal(miss.status, 404);
    assert.match(miss.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await miss.json(), {
      message: "Cannot POST /v1/does-not-exist",
      error: "Not Found",
      statusCode: 404,
    });

    const boom = await fetch(`${base}/v1/ingest/src-1`, { method: "POST" });
    assert.equal(boom.status, 500);
    const boomText = await boom.text();
    assert.equal(boomText.includes("secret-stack-detail-do-not-leak"), false);
    assert.deepEqual(JSON.parse(boomText), {
      statusCode: 500,
      message: "Internal server error",
    });

    const shell = await fetch(`${base}/`, {
      headers: { Accept: "text/html" },
    });
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /<title>UI<\/title>/);
  } finally {
    await host.close();
    rmSync(webDir, { recursive: true, force: true });
  }
});

test("host starts background loops only on listen and shuts down runtimes before closing the database pool", async () => {
  const events: string[] = [];
  const host = createStandaloneAppHost(express(), makeControllers(), {
    bootstraps: [
      {
        onApplicationBootstrap: () => {
          events.push("start:jobs");
        },
      },
      {
        onApplicationBootstrap: () => {
          events.push("start:sharing");
        },
      },
      {
        onApplicationBootstrap: () => {
          events.push("start:investigation");
        },
      },
      {
        onApplicationBootstrap: () => {
          events.push("start:rules");
        },
      },
    ],
    destroys: [
      {
        onModuleDestroy: async () => {
          events.push("destroy:jobs");
        },
      },
      {
        onModuleDestroy: async () => {
          events.push("destroy:sharing");
        },
      },
    ],
    shutdowns: [
      {
        onApplicationShutdown: async () => {
          events.push("shutdown:investigation");
        },
      },
      {
        onApplicationShutdown: async () => {
          events.push("shutdown:rules");
        },
      },
      {
        onApplicationShutdown: async () => {
          events.push("shutdown:retention");
        },
      },
      {
        onApplicationShutdown: async () => {
          events.push("shutdown:db");
        },
      },
    ],
  });
  assert.equal(events.length, 0);
  const server = await host.listen(0, "127.0.0.1");
  server.once("close", () => {
    events.push("http:closed");
  });
  assert.deepEqual(events, [
    "start:jobs",
    "start:sharing",
    "start:investigation",
    "start:rules",
  ]);
  await host.close();
  assert.deepEqual(events, [
    "start:jobs",
    "start:sharing",
    "start:investigation",
    "start:rules",
    "destroy:jobs",
    "destroy:sharing",
    "http:closed",
    "shutdown:investigation",
    "shutdown:rules",
    "shutdown:retention",
    "shutdown:db",
  ]);
});
