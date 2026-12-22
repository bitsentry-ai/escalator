import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  investigationScopeSchema,
  evidenceQuerySchema,
} from "@bitsentry-escalator/features/contracts";
import {
  RepositoryConnections,
  repositoryConnectionRevision,
  repositoryConnectionSchema,
} from "@bitsentry-escalator/features/investigation";
import {
  readRepositoryBinding,
  readRepositoryComparison,
} from "../../src/platform/database/postgres-repository-evidence.js";
const scope = investigationScopeSchema.parse({
  workspaceId: "org_a",
  serviceId: "api",
  environmentId: "prod",
  incidentId: "incident",
});
const connection = repositoryConnectionSchema.parse({
  scope: { workspaceId: "org_a", serviceId: "api", environmentId: "prod" },
  sourceId: "repository",
  targetId: "target",
  name: "API source",
  owner: "bitsentry-ai",
  repository: "api",
  secretId: null,
  enabled: true,
});
function database(replies: Array<Array<Record<string, unknown>>>) {
  return {
    query: async () => {
      const rows = replies.shift();
      assert.ok(rows, "unexpected database call");
      return { rows, rowCount: rows.length };
    },
  } as unknown as PoolClient;
}
function availableDatabase() {
  return {
    query: async () => ({
      rows: [{ revision: "7", enabled: true }],
      rowCount: 1,
    }),
  } as unknown as PoolClient;
}
test("absent, disabled and cross-scope repository connections have no binding", async () => {
  const db = availableDatabase();
  const connections = new RepositoryConnections([connection]);
  for (const input of [
    investigationScopeSchema.parse({ ...scope, serviceId: "other" }),
    investigationScopeSchema.parse({ ...scope, environmentId: "other" }),
    investigationScopeSchema.parse({ ...scope, workspaceId: "org_b" }),
  ])
    assert.equal(
      await readRepositoryBinding(db, input, "repository", connections),
      undefined,
    );
  assert.equal(
    await readRepositoryBinding(db, scope, "missing", connections),
    undefined,
  );
  assert.equal(
    await readRepositoryBinding(
      db,
      scope,
      "repository",
      new RepositoryConnections([{ ...connection, enabled: false }]),
    ),
    undefined,
  );
});
test("public repository metadata binds an enabled target and its revision", async () => {
  const db = database([[{ revision: "7", enabled: true }]]);
  const value = await readRepositoryBinding(
    db,
    scope,
    "repository",
    new RepositoryConnections([connection]),
  );
  assert.equal(value?.revision, repositoryConnectionRevision(connection, "7"));
});
test("missing or disabled targets cannot authorize an otherwise configured repository", async () => {
  for (const rows of [[], [{ revision: "7", enabled: false }]]) {
    const db = database([rows]);
    assert.equal(
      await readRepositoryBinding(
        db,
        scope,
        "repository",
        new RepositoryConnections([connection]),
      ),
      undefined,
    );
  }
});
test("private connections bind when their configured secret is available", async () => {
  const privateConnection = { ...connection, secretId: "repo_pat" };
  const db = database([
    [{ revision: "7", enabled: true }],
    [{ id: "repo_pat" }],
  ]);
  const value = await readRepositoryBinding(
    db,
    scope,
    "repository",
    new RepositoryConnections([privateConnection]),
  );
  assert.deepEqual(value?.connection, privateConnection);
});
test("an unavailable credential denies a private connection before provider access", async () => {
  const db = database([[{ revision: "7", enabled: true }], []]);
  assert.equal(
    await readRepositoryBinding(
      db,
      scope,
      "repository",
      new RepositoryConnections([{ ...connection, secretId: "revoked" }]),
    ),
    undefined,
  );
});
test("comparison selection rejects a different source or environment", async () => {
  const db = availableDatabase();
  const query = evidenceQuerySchema.parse({
    kind: "git_diff",
    sourceId: "other",
    window: {
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-01T01:00:00.000Z",
    },
    limit: 5,
  });
  assert.equal(
    await readRepositoryComparison(
      db,
      scope,
      query,
      connection,
      "2026-10-01T02:00:00.000Z",
    ),
    undefined,
  );
  assert.equal(
    await readRepositoryComparison(
      db,
      investigationScopeSchema.parse({ ...scope, environmentId: "other" }),
      { ...query, sourceId: "repository" },
      connection,
      "2026-10-01T02:00:00.000Z",
    ),
    undefined,
  );
});
