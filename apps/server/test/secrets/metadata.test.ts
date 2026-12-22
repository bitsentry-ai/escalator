import test from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { PostgresSecretWriter } from "../../src/platform/secrets/postgres-secret.writer.js";
import type { SecretKeyRing } from "../../src/platform/secrets/keyring.js";
import {
  workspaceIdSchema,
  responderIdSchema,
  type Actor,
} from "@bitsentry-escalator/features/contracts";
import { batchReply } from "../support/pg-batch.js";
test("credential metadata is paged, bounded and refused to non-administrators", async () => {
  const pool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.startsWith("BEGIN"))
          return batchReply(sql, () => ({ rows: [] }));
        return {
          rows: sql.includes("SELECT id,name")
            ? [
                { id: "b", name: "B" },
                { id: "c", name: "C" },
                { id: "d", name: "D" },
              ]
            : [],
        };
      },
      release() {},
    }),
  } as unknown as Pool;
  const writer = new PostgresSecretWriter(pool, {} as SecretKeyRing);
  const actor: Actor = {
    workspaceId: workspaceIdSchema.parse("local"),
    responderId: responderIdSchema.parse("owner"),
    role: "administrator",
  };
  assert.deepEqual(await writer.list(actor, { limit: 2, after: "a" }), {
    items: [
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ],
    next: "c",
  });
  await assert.rejects(writer.list({ ...actor, role: "viewer" }, {}), {
    code: "secret_unavailable",
  });
  await assert.rejects(writer.list(actor, { limit: 51 }));
});
