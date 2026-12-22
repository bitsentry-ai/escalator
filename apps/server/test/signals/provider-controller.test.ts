import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import type {
  ProviderHttp,
  ProviderHttpRequest,
} from "@bitsentry-escalator/features/application";
import { ProviderIngestController } from "../../src/platform/http/ingest/provider.controller.js";
function transport(body: unknown) {
  const req = Object.assign(new EventEmitter(), {
    body,
    headers: {
      "content-type": "application/json",
      "sentry-hook-signature": "signature",
      cookie: "untrusted",
    },
  });
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false,
    destroyed: false,
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    setHeader(key: string, value: string) {
      this.headers[key] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(value: unknown) {
      this.body = value;
      this.writableEnded = true;
      return this;
    },
  });
  return { req, res };
}
test("provider controller preserves signed bytes and clears raw evidence", async () => {
  const data = Buffer.from('{ "signed": true }');
  const f = transport(data);
  const controller = new ProviderIngestController({
    accept: async (request: ProviderHttpRequest) =>
      request.signature === "signature" &&
      Buffer.from(request.body).toString() === '{ "signed": true }'
        ? { status: 202, body: { state: "accepted", signalIds: ["event"] } }
        : { status: 401, body: { error: "unauthorized" } },
  } as unknown as ProviderHttp);
  await controller.accept(
    "sentry",
    "receiver",
    f.req as unknown as Request,
    f.res as unknown as Response,
  );
  assert.equal(f.req.body, undefined);
  assert.ok(data.every((value) => value === 0));
  assert.equal(f.res.statusCode, 202);
  assert.equal(f.res.headers["Cache-Control"], "no-store");
});
test("provider controller rejects a pre-parsed body and aborts work on disconnected responses", async () => {
  const f = transport(Buffer.from("{}"));
  const controller = new ProviderIngestController({
    accept: async (request: ProviderHttpRequest) => {
      f.res.emit("close");
      return request.signal.aborted
        ? { status: 499, body: { error: "aborted" } }
        : { status: 202, body: { state: "accepted" } };
    },
  } as unknown as ProviderHttp);
  const invalid = transport({ parsed: true });
  await controller.accept(
    "sentry",
    "receiver",
    invalid.req as unknown as Request,
    invalid.res as unknown as Response,
  );
  assert.equal(invalid.res.statusCode, 503);
  await controller.accept(
    "sentry",
    "receiver",
    f.req as unknown as Request,
    f.res as unknown as Response,
  );
  assert.equal(f.res.statusCode, 499);
});
