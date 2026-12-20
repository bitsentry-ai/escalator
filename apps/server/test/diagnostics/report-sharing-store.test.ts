import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { PostgresReportSharingStore } from "../../src/platform/database/postgres-report-sharing.store.js";

const installId = "4f9c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
/** A pool whose only client fails its pending query when destroyed, like a pg client. */
function fixture(onQuery: (sql: string) => Promise<void> | void) {
  const queries: string[] = [];
  const released: (boolean | undefined)[] = [];
  const stalled: ((error: Error) => void)[] = [];
  const client = {
    async query(sql: string) {
      if (released.length > 0) throw new Error("Client was released");
      queries.push(sql);
      await onQuery(sql);
      return { rows: [{ install_id: installId }] };
    },
    release(destroy?: boolean) {
      released.push(destroy);
      for (const reject of stalled) reject(new Error("Connection terminated"));
    },
  };
  let connects = 0;
  const pool = {
    async connect() {
      connects++;
      return client;
    },
  };
  return {
    store: new PostgresReportSharingStore(pool as unknown as Pool),
    queries,
    released,
    stall: () => new Promise<void>((_resolve, reject) => stalled.push(reject)),
    connects: () => connects,
  };
}

test("a claim commits and returns the connection to the pool", async () => {
  const f = fixture(() => undefined);
  assert.equal(await f.store.claim(new AbortController().signal), installId);
  assert.match(f.queries[0], /^BEGIN; /);
  assert.equal(f.queries.at(-1), "COMMIT");
  assert.deepEqual(f.released, [false]);
});

test(
  "an abort during a stalled statement destroys the connection and rejects",
  { timeout: 2000 },
  async () => {
    const abort = new AbortController();
    const f = fixture((sql) => {
      if (!sql.startsWith("UPDATE")) return undefined;
      const pending = f.stall();
      abort.abort();
      return pending;
    });
    await assert.rejects(f.store.claim(abort.signal), {
      message: "Report sharing state unavailable",
    });
    assert.deepEqual(f.released, [true]);
    assert.equal(f.queries.includes("COMMIT"), false);
  },
);

test("an already aborted signal checks out nothing", async () => {
  const abort = new AbortController();
  abort.abort();
  const f = fixture(() => undefined);
  await assert.rejects(f.store.arm(abort.signal));
  assert.deepEqual(f.queries, []);
  assert.deepEqual(f.released, []);
  assert.equal(f.connects(), 0);
});
