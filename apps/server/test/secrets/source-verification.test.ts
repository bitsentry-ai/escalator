import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Pool } from "pg";
import { fixtureToken, seedSignalFixture } from "@escalator-test/signals";
import {
  responderIdSchema,
  signalSourceSchema,
  workspaceIdSchema,
} from "@bitsentry-escalator/features/contracts";
import {
  SignalIngressError,
  type SourceVerificationUse,
} from "@bitsentry-escalator/features/application";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresSignalRepository } from "../../src/platform/database/repositories.js";
import { scopedTransaction } from "../../src/platform/database/scoped.js";
import { SecretKeyRing } from "../../src/platform/secrets/keyring.js";
import { PostgresSecretWriter } from "../../src/platform/secrets/postgres-secret.writer.js";
import { PostgresSourceVerificationSecrets } from "../../src/platform/secrets/source-verification.store.js";
import {
  postgresFixture,
  testDatabaseConfigured,
} from "../database/postgres-fixture.js";
import { batchReply } from "../support/pg-batch.js";
function fixture() {
  const workspaceId = workspaceIdSchema.parse("workspace");
  const use: SourceVerificationUse = {
    workspaceId,
    sourceId: "source",
    sourceVersion: 1,
    grantId: "receiver",
    receiverHash: "a".repeat(64),
    secretId: "secret",
    signal: new AbortController().signal,
  };
  const at = "2026-10-02T00:00:00.000Z";
  const keys = SecretKeyRing.parse({
    version: 1,
    activeKeyId: "fixture",
    keys: { fixture: Buffer.alloc(32, 1).toString("base64") },
  });
  const row = {
    source: {
      id: use.sourceId,
      serviceId: "service",
      environmentId: "production",
      name: "Sentry",
      kind: "sentry",
      enabled: true,
      version: 1,
      grouping: "source-fingerprint",
      recovery: "manual",
      recoveryHoldSeconds: 60,
      authSecretId: use.secretId,
      intake: { mode: "sentry-hmac" },
      createdAt: at,
      updatedAt: at,
    },
    grant: {
      id: use.grantId,
      sourceId: use.sourceId,
      tokenHash: use.receiverHash,
      scope: "signal:write",
      createdAt: at,
      expiresAt: "2026-10-03T00:00:00.000Z",
      revokedAt: null as string | null,
    },
    secret_id: use.secretId,
    workspace_id: workspaceId,
    disabled_at: null as Date | null,
    service_enabled: true,
    envelope: keys.seal(
      { id: use.secretId, workspaceId },
      Buffer.from("verification-key"),
    ),
  };
  let missing = false;
  let now = new Date(at);
  const pool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.startsWith("BEGIN"))
          return batchReply(sql, () => ({ rows: [] }));
        if (sql.startsWith("SELECT s.data"))
          return { rows: missing ? [] : [row] };
        if (sql === "SELECT clock_timestamp() AS now")
          return { rows: [{ now }] };
        return { rows: [] };
      },
      release() {},
    }),
  } as unknown as Pool;
  return {
    use,
    row,
    store: new PostgresSourceVerificationSecrets(pool, keys),
    missing: () => {
      missing = true;
    },
    expire: () => {
      now = new Date("2026-10-03T00:00:00.000Z");
    },
  };
}
test("source verification releases the stored secret and clears owned plaintext", async () => {
  const f = fixture();
  let owned: Uint8Array | undefined;
  const result = await f.store.withSecret(f.use, (bytes) => {
    owned = bytes;
    return Buffer.from(bytes).toString() === "verification-key";
  });
  assert.equal(result, true);
  assert.ok(owned?.every((value) => value === 0));
});
test("missing, disabled, revoked and expired source claims never release a secret", async () => {
  for (const change of [
    "missing",
    "disabled",
    "revoked",
    "expired",
    "foreign",
    "version",
    "service",
  ] as const) {
    const f = fixture();
    if (change === "missing") f.missing();
    else if (change === "disabled") f.row.disabled_at = new Date();
    else if (change === "revoked")
      f.row.grant.revokedAt = "2026-10-02T00:00:00.000Z";
    else if (change === "expired") f.expire();
    else if (change === "foreign")
      f.row.workspace_id = workspaceIdSchema.parse("foreign");
    else if (change === "version") f.row.source.version = 2;
    else if (change === "service") f.row.service_enabled = false;
    let consumed = false;
    await assert.rejects(
      f.store.withSecret(f.use, () => {
        consumed = true;
      }),
      { code: "secret_unavailable" },
    );
    assert.equal(consumed, false);
  }
});
test("callback signature failures retain their safe classification while plaintext is erased", async () => {
  const f = fixture();
  let owned: Uint8Array | undefined;
  await assert.rejects(
    f.store.withSecret(f.use, (bytes) => {
      owned = bytes;
      throw new SignalIngressError("invalid_token");
    }),
    { code: "invalid_token" },
  );
  assert.ok(owned?.every((value) => value === 0));
});

test(
  "PostgreSQL releases a source secret only to its own receiver, workspace and purpose",
  {
    skip: testDatabaseConfigured()
      ? false
      : "Not runtime-verified: no configured disposable PostgreSQL",
  },
  async () => {
    const database = await postgresFixture(
      await readMigrations(resolve("migrations")),
    );
    try {
      const workspaceId = workspaceIdSchema.parse(randomUUID());
      const signals = new PostgresSignalRepository(database.app);
      await signals.transaction(workspaceId, seedSignalFixture);
      const keys = SecretKeyRing.parse({
        version: 1,
        activeKeyId: "fixture",
        keys: { fixture: Buffer.alloc(32, 1).toString("base64") },
      });
      const secret = await new PostgresSecretWriter(database.app, keys).create(
        {
          workspaceId,
          responderId: responderIdSchema.parse("owner"),
          role: "administrator",
        },
        "Sentry",
        Buffer.from("verification-key"),
      );
      const use: SourceVerificationUse = {
        workspaceId,
        sourceId: "signed",
        sourceVersion: 1,
        grantId: "token",
        receiverHash: "a".repeat(64),
        secretId: secret.id,
        signal: new AbortController().signal,
      };
      await signals.transaction(workspaceId, async (tx) => {
        await tx.sources.insert(
          signalSourceSchema.parse({
            ...fixture().row.source,
            id: use.sourceId,
            workspaceId,
            authSecretId: secret.id,
            createdAt: tx.now,
            updatedAt: tx.now,
          }),
        );
        await tx.tokens.insert({
          ...fixtureToken(tx, use.receiverHash),
          sourceId: use.sourceId,
        });
      });
      const store = new PostgresSourceVerificationSecrets(database.app, keys);
      const read = (change: Partial<SourceVerificationUse> = {}) =>
        store.withSecret({ ...use, ...change }, (bytes) =>
          Buffer.from(bytes).toString(),
        );
      assert.equal(await read(), "verification-key");
      for (const change of [
        { receiverHash: "b".repeat(64) },
        { workspaceId: workspaceIdSchema.parse("other") },
        { sourceId: "source" },
      ])
        await assert.rejects(read(change), { code: "secret_unavailable" });
      await scopedTransaction(
        database.app,
        workspaceId,
        { statementTimeout: "5s", compatibility: "none" },
        (client) =>
          client.query(
            "UPDATE escalator_secret SET purpose='authentication' WHERE id=$1",
            [secret.id],
          ),
      );
      await assert.rejects(read(), { code: "secret_unavailable" });
    } finally {
      await database.dispose();
    }
  },
);
