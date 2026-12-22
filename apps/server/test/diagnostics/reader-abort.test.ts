import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { workspaceIdSchema } from "@bitsentry-escalator/features/contracts";
import { PostgresDiagnosticsReader } from "../../src/platform/database/postgres-diagnostics.reader.js";
import { batchReply } from "../support/pg-batch.js";

const scope = workspaceIdSchema.parse("local-diagnostics");

/** A pool whose only client refuses queries once released, like a destroyed pg client. */
function fixture(onConnect: () => void, onQuery: (sql: string) => void) {
  const released: (boolean | undefined)[] = [];
  const client = {
    async query(sql: string) {
      if (released.length > 0) throw new Error("Client was released");
      onQuery(sql);
      return batchReply(sql, () => ({ rows: [] }));
    },
    release(destroy?: boolean) {
      released.push(destroy);
    },
  };
  const pool = {
    async connect() {
      onConnect();
      return client;
    },
  };
  return {
    reader: new PostgresDiagnosticsReader(pool as unknown as Pool),
    released,
  };
}
function afterTicks(ticks: number, action: () => void) {
  let chain = Promise.resolve();
  for (let tick = 0; tick < ticks; tick++) chain = chain.then(() => undefined);
  void chain.then(action);
}

test("an abort at any moment around checkout returns the client exactly once", async () => {
  for (let ticks = 0; ticks <= 12; ticks++) {
    const abort = new AbortController();
    const f = fixture(
      () => afterTicks(ticks, () => abort.abort()),
      () => undefined,
    );
    await f.reader.read(scope, abort.signal).catch(() => undefined);
    assert.equal(f.released.length, 1, `released once at ${ticks} ticks`);
  }
});

test("an abort during a section destroys the client and blanks the report", async () => {
  const abort = new AbortController();
  const f = fixture(
    () => undefined,
    (sql) => {
      if (sql.includes("set_config")) abort.abort();
    },
  );
  const result = await f.reader.read(scope, abort.signal);
  assert.deepEqual(result, {
    schemaVersion: null,
    setup: null,
    configuration: null,
    activity: null,
    attention: null,
  });
  assert.deepEqual(f.released, [true]);
});
