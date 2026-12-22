import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { createServer, type AddressInfo } from "node:net";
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

test("direct Express host preserves Nest HTTP status codes, JSON 404/500 bodies, error reporting, and static web order", async () => {
  const webDir = mkdtempSync(join(tmpdir(), "escalator-http-contract-"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>UI</title>");
  const reported: { route: string; message: string }[] = [];
  const app = express();
  app.use("/v1/ingest", (req, _res, next) => {
    req.body = Buffer.from("{}");
    next();
  });
  app.get("/test-client-error", (_req, _res, next) => {
    const err = Object.assign(new Error("internal-file-path-not-leaked"), {
      statusCode: 416,
    });
    next(err);
  });
  const host = createStandaloneAppHost(
    app,
    makeControllers({ throwOnIngest: true }),
    { bootstraps: [], destroys: [], shutdowns: [] },
    (error, route) => {
      reported.push({
        route,
        message: error instanceof Error ? error.message : String(error),
      });
    },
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

    const miss = await fetch(`${base}/v1/does-not-exist?foo=1`, {
      method: "POST",
    });
    assert.equal(miss.status, 404);
    assert.match(miss.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await miss.json(), {
      message: "Cannot POST /v1/does-not-exist?foo=1",
      error: "Not Found",
      statusCode: 404,
    });

    const clientErr = await fetch(`${base}/test-client-error`);
    assert.equal(clientErr.status, 416);
    const clientErrText = await clientErr.text();
    assert.equal(clientErrText.includes("internal-file-path-not-leaked"), false);
    assert.deepEqual(JSON.parse(clientErrText), {
      statusCode: 416,
      message: "Range Not Satisfiable",
    });
    assert.equal(reported.length, 0);

    const boom = await fetch(`${base}/v1/ingest/src-1`, { method: "POST" });
    assert.equal(boom.status, 500);
    const boomText = await boom.text();
    assert.equal(boomText.includes("secret-stack-detail-do-not-leak"), false);
    assert.deepEqual(JSON.parse(boomText), {
      statusCode: 500,
      message: "Internal server error",
    });
    assert.deepEqual(reported, [
      { route: "http.ingest", message: "secret-stack-detail-do-not-leak" },
    ]);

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

test("host shutdown still closes HTTP server and database pool if a destroy hook fails", async () => {
  const events: string[] = [];
  const host = createStandaloneAppHost(express(), makeControllers(), {
    bootstraps: [],
    destroys: [
      {
        onModuleDestroy: async () => {
          events.push("destroy:boom");
          throw new Error("destroy failed");
        },
      },
      {
        onModuleDestroy: async () => {
          events.push("destroy:second");
        },
      },
    ],
    shutdowns: [
      {
        onApplicationShutdown: async () => {
          events.push("shutdown:db");
        },
      },
    ],
  });
  const server = await host.listen(0, "127.0.0.1");
  server.once("close", () => {
    events.push("http:closed");
  });
  await assert.rejects(() => host.close(), /destroy failed/);
  assert.deepEqual(events, [
    "destroy:boom",
    "destroy:second",
    "http:closed",
    "shutdown:db",
  ]);
});

test("listen failure on an already-bound port does not run bootstraps or register signals", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const port = (blocker.address() as AddressInfo).port;
  let started = false;
  const beforeSigterm = process.listenerCount("SIGTERM");
  const host = createStandaloneAppHost(express(), makeControllers(), {
    bootstraps: [
      {
        onApplicationBootstrap: () => {
          started = true;
        },
      },
    ],
    destroys: [],
    shutdowns: [],
  });
  try {
    await assert.rejects(() => host.listen(port, "127.0.0.1"), /EADDRINUSE/);
    assert.equal(started, false);
    assert.equal(process.listenerCount("SIGTERM"), beforeSigterm);
  } finally {
    await host.close();
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test("repeat SIGTERM mid-drain does not detach early and shutdown failures report without unhandledRejection", async () => {
  let releaseDrain!: () => void;
  const drainGate = new Promise<void>((resolve) => {
    releaseDrain = resolve;
  });
  const reported: { route: string; message: string }[] = [];
  const kills: { pid: number; signal: string | number | undefined }[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  const originalKill = process.kill;
  const beforeSigterm = process.listenerCount("SIGTERM");
  let killResolved!: () => void;
  const killPromise = new Promise<void>((resolve) => {
    killResolved = resolve;
  });

  process.on("unhandledRejection", onUnhandled);
  process.kill = ((pid: number, signal?: string | number) => {
    kills.push({ pid, signal });
    killResolved();
    return true;
  }) as typeof process.kill;

  const host = createStandaloneAppHost(
    express(),
    makeControllers(),
    {
      bootstraps: [],
      destroys: [
        {
          onModuleDestroy: async () => {
            await drainGate;
            throw new Error("drain-failure-logged");
          },
        },
      ],
      shutdowns: [],
    },
    (error, route) => {
      reported.push({
        route,
        message: error instanceof Error ? error.message : String(error),
      });
    },
  );

  try {
    await host.listen(0, "127.0.0.1");
    assert.equal(process.listenerCount("SIGTERM"), beforeSigterm + 1);
    assert.equal(process.listenerCount("SIGHUP") >= 1, true);

    const listeners = process.listeners("SIGTERM");
    const handler = listeners[listeners.length - 1] as () => void;
    handler();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Handler must stay installed as a no-op during drain so a repeat signal cannot kill mid-drain.
    assert.equal(process.listenerCount("SIGTERM"), beforeSigterm + 1);
    assert.equal(kills.length, 0);
    handler();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(kills.length, 0);

    releaseDrain();
    await killPromise;
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.equal(process.listenerCount("SIGTERM"), beforeSigterm);
    assert.deepEqual(kills, [{ pid: process.pid, signal: "SIGTERM" }]);
    assert.deepEqual(reported, [
      { route: "http.shutdown", message: "drain-failure-logged" },
    ]);
    assert.equal(unhandled.length, 0);
  } finally {
    releaseDrain();
    process.kill = originalKill;
    process.off("unhandledRejection", onUnhandled);
    await host.close().catch(() => {});
  }
});

test("post-header route error reports fault and destroys socket without Express stderr stack", async () => {
  const reported: { route: string; message: string }[] = [];
  const stderrChunks: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;

  const app = express();
  app.get("/stream-boom", (_req, res, next) => {
    res.locals.escalatorRoute = "http.stream";
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.flushHeaders();
    next(new Error("post-header-secret-stack"));
  });
  const host = createStandaloneAppHost(
    app,
    makeControllers(),
    { bootstraps: [], destroys: [], shutdowns: [] },
    (error, route) => {
      reported.push({
        route,
        message: error instanceof Error ? error.message : String(error),
      });
    },
  );
  const server = await host.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(async () => {
      const response = await fetch(`${base}/stream-boom`);
      await response.text();
    });
    assert.deepEqual(reported, [
      { route: "http.stream", message: "post-header-secret-stack" },
    ]);
    assert.equal(
      stderrChunks.join("").includes("post-header-secret-stack"),
      false,
    );
  } finally {
    process.stderr.write = originalWrite;
    await host.close();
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
