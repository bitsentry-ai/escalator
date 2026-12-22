import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import type { DeploymentWatchHttp } from "@bitsentry-escalator/features/application";
import { DeploymentWatchController } from "../../src/features/deploy/watch.controller.js";

test("watch GET accepts only bearer authority and never caches its response", async () => {
  const headers = new Map<string, string>();
  const http = {
    read: async (_id: string, authorization?: string) =>
      authorization === "Bearer grant"
        ? { status: 200, body: { state: "watching" } }
        : { status: 401, body: { error: "unauthorized" } },
  } as unknown as DeploymentWatchHttp;
  const controller = new DeploymentWatchController(http);
  let status = 0;
  const res = {
    setHeader: (key: string, value: string) => headers.set(key, value),
    status: (value: number) => {
      status = value;
      return res;
    },
    json: () => res,
  } as unknown as Response;
  const read = (request: Record<string, unknown>) =>
    controller.read("deployment", request as unknown as Request, res);
  await read({
    headers: {},
    query: { token: "grant", authorization: "Bearer grant" },
    cookies: { token: "grant", authorization: "Bearer grant" },
  });
  assert.equal(status, 401);
  await read({ headers: { authorization: "Bearer grant" } });
  assert.equal(status, 200);
  assert.equal(headers.get("Cache-Control"), "no-store");
});
