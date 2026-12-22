import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import type { DeploymentHttp } from "@bitsentry-escalator/features/application";
import { DeploymentController } from "../../src/features/deploy/deploy.controller.js";
test("deployment ingress requires raw bytes, strips request evidence and is never cached", async () => {
  const http = {
    start: async () => ({ status: 429, body: { error: "busy" } }),
    finish: async () => ({ status: 202, body: { state: "accepted" } }),
  } as unknown as DeploymentHttp;
  const controller = new DeploymentController(http);
  const headers = new Map<string, string>();
  let status = 0;
  const response = {
    setHeader: (key: string, value: string) => headers.set(key, value),
    status: (code: number) => {
      status = code;
      return response;
    },
    json: () => response,
  } as unknown as Response;
  const malformed = { body: { secret: "private" }, headers: {} } as Request;
  await controller.start(malformed, response);
  assert.equal(status, 503);
  assert.equal(malformed.body, undefined);
  const req = {
    body: Buffer.from("{}"),
    headers: {
      authorization: "Bearer token",
      "content-type": "application/json",
      "idempotency-key": ["a", "b"],
    },
  } as unknown as Request;
  await controller.start(req, response);
  assert.equal(req.body, undefined);
  assert.equal(status, 429);
  assert.equal(headers.get("Retry-After"), "1");
  assert.equal(headers.get("Cache-Control"), "no-store");
  await controller.finish(
    "deployment",
    {
      body: Buffer.from("{}"),
      headers: { "idempotency-key": "one" },
    } as unknown as Request,
    response,
  );
  assert.equal(status, 202);
});
