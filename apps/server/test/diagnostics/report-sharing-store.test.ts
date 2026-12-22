import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { PostgresReportSharingStore } from "../../src/platform/database/postgres-report-sharing.store.js";

const installId = "4f9c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
/** A pool whose only client fails its pending query when destroyed, like a pg client. */
function fixture(onQuery: (sql: string) => Promise<void> | void) {
  const released: (boolean | undefined)[] = [];
  const stalled: ((error: Error) => void)[] = [];
  const client = {
    async query(sql: string) {
      if (released.length > 0) throw new Error("Client was released");
      await onQuery(sql);
      return { rows: [{ install_id: installId }] };
    },
    release(destroy?: boolean) {
      released.push(destroy);
      for (const reject of stalled) reject(new Error("Connection terminated"));
    },
  };
  const pool = {
    async connect() {
      return client;
    },
  };
  return {
    store: new PostgresReportSharingStore(pool as unknown as Pool),
    released,
    stall: () => new Promise<void>((_resolve, reject) => stalled.push(reject)),
  };
}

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
  },
);
