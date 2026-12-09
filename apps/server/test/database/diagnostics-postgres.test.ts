import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { Pool } from "pg";
import { seedPagingFixture } from "@escalator-test/paging";
import {
  diagnosticsSectionSchemas,
  workspaceIdSchema,
  workspaceSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresPagingRepository } from "../../src/platform/database/paging.repository.js";
import { PostgresDiagnosticsReader } from "../../src/platform/database/postgres-diagnostics.reader.js";
import { postgresFixture, testDatabaseConfigured } from "./postgres-fixture.js";

const options = testDatabaseConfigured()
  ? {}
  : {
      skip: "Not runtime-verified: configure ESCALATOR_TEST_DATABASE_URL and ESCALATOR_TEST_MIGRATION_DATABASE_URL on a disposable database",
    };

async function scoped(
  pool: Pool,
  scope: WorkspaceId,
  statements: [string, unknown[]][],
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.workspace_id', $1, true)", [
      scope,
    ]);
    for (const [sql, values] of statements)
      await client.query(sql, [scope, ...values]);
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}

test(
  "diagnostics counts seeded rows and stays inside the workspace",
  options,
  async () => {
    const fixture = await postgresFixture(
      await readMigrations(resolve("migrations")),
    );
    try {
      const a = workspaceIdSchema.parse("diagnostics_a");
      const b = workspaceIdSchema.parse("diagnostics_b");
      await new PostgresPagingRepository(fixture.app).transaction(
        a,
        seedPagingFixture,
      );
      await fixture.repository.transaction(b, (tx) =>
        tx.workspace.insert(
          workspaceSchema.parse({
            id: b,
            name: "Other",
            createdAt: tx.now,
            updatedAt: tx.now,
          }),
        ),
      );
      const now = new Date().toISOString();
      await scoped(fixture.app, a, [
        [
          "INSERT INTO escalator_secret (workspace_id,id,name,envelope,channel) VALUES ($1,'hook','Hook',$2::jsonb,'webhook')",
          [
            JSON.stringify({
              version: 1,
              keyId: "k",
              nonce: "n",
              ciphertext: "c",
              tag: "t",
            }),
          ],
        ],
        [
          "INSERT INTO escalator_delivery_attempt (workspace_id,id,data,delivery_id,attempt) VALUES ($1,'attempt-2',$2::jsonb,'delivery',2)",
          [
            JSON.stringify({
              id: "attempt-2",
              deliveryId: "delivery",
              attempt: 2,
              claimToken: "claim-2",
              startedAt: now,
              finishedAt: now,
              outcome: "failed",
              providerReceiptId: null,
              completedAfterAcknowledgement: false,
              retryable: false,
              failureReason: "secret_unavailable",
            }),
          ],
        ],
        [
          "INSERT INTO escalator_page_step (workspace_id,id,data,page_id,logical_step_id) VALUES ($1,'step-2',$2::jsonb,'page','second')",
          [
            JSON.stringify({
              id: "step-2",
              pageId: "page",
              logicalStepId: "second",
              dueAt: now,
              recordedAt: now,
              disposition: "uncovered",
              recipientIds: [],
            }),
          ],
        ],
        ...["paging.step", `health.watchdog.${"c".repeat(64)}`].map(
          (kind, index): [string, unknown[]] => [
            "INSERT INTO escalator_job (workspace_id,id,kind,idempotency_key,payload,due_at,state,completed_at) VALUES ($1,$2,$3,$2,'{}',now(),'failed',now())",
            [`job-${index}`, kind],
          ],
        ),
        [
          "INSERT INTO escalator_outbox (workspace_id,id,kind,idempotency_key,payload,due_at,state,completed_at) VALUES ($1,'send-1','paging.send','send-1','{}',now(),'failed',now())",
          [],
        ],
      ]);
      const reader = new PostgresDiagnosticsReader(fixture.app);
      const report = await reader.read(a, new AbortController().signal);
      assert.equal(report.schemaVersion, 1);
      const setup = diagnosticsSectionSchemas.setup.parse(report.setup);
      assert.deepEqual(setup, {
        service: true,
        environment: true,
        channelCredential: true,
        contact: false,
        schedule: false,
        enabledPolicy: false,
        signalSourceOrMonitor: false,
        firstIncident: true,
        firstPageAccepted: false,
        firstAcknowledgement: false,
      });
      const configuration = diagnosticsSectionSchemas.configuration.parse(
        report.configuration,
      );
      assert.equal(configuration.services, 1);
      assert.deepEqual(configuration.responders, {
        administrator: 0,
        responder: 2,
        viewer: 0,
      });
      const activity = diagnosticsSectionSchemas.activity.parse(
        report.activity,
      );
      assert.equal(activity.incidentsOpened, 1);
      assert.equal(activity.pagesByState.open, 1);
      assert.deepEqual(activity.attemptsByChannel.pushover, {
        in_flight: 1,
        accepted: 0,
        failed: 1,
        unknown: 0,
      });
      assert.deepEqual(activity.stepsByDisposition, {
        dispatch: 1,
        skipped: 0,
        uncovered: 1,
      });
      assert.deepEqual(activity.escalationDepth, {
        one: 1,
        two: 0,
        threeOrMore: 0,
      });
      assert.equal(activity.lastIncident, "day");
      assert.equal(activity.lastAcknowledgement, "none");
      const attention = diagnosticsSectionSchemas.attention.parse(
        report.attention,
      );
      assert.equal(attention.failedDeliveries.pushover.secret_unavailable, 1);
      assert.equal(attention.uncoveredSteps, 1);
      assert.equal(attention.exhaustedPages, 0);
      assert.equal(attention.failedWork["paging.step"], 1);
      assert.equal(attention.failedWork["health.watchdog"], 1);
      assert.equal(attention.failedWork["paging.send"], 1);
      assert.equal(attention.failedWork.other, 0);

      const other = await reader.read(b, new AbortController().signal);
      assert.equal(
        diagnosticsSectionSchemas.setup.parse(other.setup).firstIncident,
        false,
      );
      assert.equal(
        diagnosticsSectionSchemas.configuration.parse(other.configuration)
          .services,
        0,
      );
      const otherAttention = diagnosticsSectionSchemas.attention.parse(
        other.attention,
      );
      assert.equal(otherAttention.failedWork["paging.step"], 0);
      assert.equal(otherAttention.uncoveredSteps, 0);
    } finally {
      await fixture.dispose();
    }
  },
);
