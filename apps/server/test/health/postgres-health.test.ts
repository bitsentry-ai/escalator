import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { workspaceIdSchema } from "@bitsentry-escalator/features/contracts";
import { PostgresHealthReader } from "../../src/platform/health/postgres-health.reader.js";
import { batchReply } from "../support/pg-batch.js";
const scope = workspaceIdSchema.parse("local-health");
const now = new Date("2026-10-03T00:00:00.000Z");
function fixture(
  rows: unknown[] = [
    {
      database_now: now,
      oldest_job: null,
      oldest_outbox: null,
      oldest_paging: null,
    },
  ],
) {
  const released: unknown[] = [];
  const client = {
    async query(sql: string) {
      if (sql.startsWith("BEGIN")) return batchReply(sql, () => ({ rows: [] }));
      return { rows: sql.includes("AS database_now") ? rows : [] };
    },
    release(destroy?: boolean) {
      released.push(destroy);
    },
  };
  const pool = {
    async connect() {
      return client;
    },
  };
  return {
    reader: new PostgresHealthReader(pool as unknown as Pool),
    client,
    pool,
    released,
  };
}
test("missing workspace and invalid database timestamps fail and destroy the checkout", async () => {
  for (const rows of [
    [],
    [
      {
        database_now: "invalid",
        oldest_job: null,
        oldest_outbox: null,
        oldest_paging: null,
      },
    ],
  ]) {
    const f = fixture(rows);
    await assert.rejects(
      f.reader.read(scope, new AbortController().signal),
      /Operational health database unavailable/,
    );
    assert.deepEqual(f.released, [true]);
  }
});
test("cancellation while waiting returns a late checkout to the pool", async () => {
  const f = fixture();
  let deliver!: (client: typeof f.client) => void;
  f.pool.connect = () =>
    new Promise((resolve) => {
      deliver = resolve;
    });
  const controller = new AbortController();
  const result = f.reader.read(scope, controller.signal);
  await Promise.resolve();
  controller.abort();
  await assert.rejects(result, /Health connection unavailable/);
  await assert.rejects(
    f.reader.read(scope, new AbortController().signal),
    /Health connection unavailable/,
  );
  deliver(f.client);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(f.released, [undefined]);
});
test("cancellation during a query destroys its connection", async () => {
  const f = fixture();
  const controller = new AbortController();
  f.client.query = async () => {
    controller.abort();
    throw new Error("private database detail");
  };
  await assert.rejects(
    f.reader.read(scope, controller.signal),
    (error) =>
      error instanceof Error &&
      error.message === "Operational health database unavailable",
  );
  assert.deepEqual(f.released, [true]);
});
test("pool rejection is redacted", async () => {
  const reader = new PostgresHealthReader({
    connect: async () => {
      throw new Error("private connection details");
    },
  } as unknown as Pool);
  await assert.rejects(
    reader.read(scope, new AbortController().signal),
    /Health connection unavailable/,
  );
});
