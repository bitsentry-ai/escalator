import { pagingFailureScenarios } from "@escalator-test/paging-scenarios";
import { PostgresWorkStore } from "../../src/platform/jobs/postgres-work.store.js";
import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pagingConformance, seedPagingFixture } from "@escalator-test/paging";
import {
  responderIdSchema,
  workspaceIdSchema,
} from "@bitsentry-escalator/features/contracts";
import {
  cancelDeliveryWork,
  pagingWorkId,
} from "@bitsentry-escalator/features/application";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresPagingRepository } from "../../src/platform/database/repositories.js";
import { postgresFixture, testDatabaseConfigured } from "./postgres-fixture.js";

const options = testDatabaseConfigured()
  ? {}
  : {
      skip: "Not runtime-verified: configure ESCALATOR_TEST_DATABASE_URL and ESCALATOR_TEST_MIGRATION_DATABASE_URL on a disposable database",
    };
const create = async () =>
  postgresFixture(await readMigrations(resolve("migrations")));
pagingConformance(
  "standalone PostgreSQL paging",
  async () => {
    const fixture = await create();
    return {
      repository: new PostgresPagingRepository(fixture.app),
      dispose: () => fixture.dispose(),
    };
  },
  options,
);

test(
  "paging RLS hides populated tables without scope and rejects foreign writes",
  options,
  async () => {
    const fixture = await create();
    try {
      const scope = workspaceIdSchema.parse("paging_rls");
      const repository = new PostgresPagingRepository(fixture.app);
      await repository.transaction(scope, seedPagingFixture);
      for (const table of [
        "escalator_incident",
        "escalator_page",
        "escalator_page_step",
        "escalator_delivery",
        "escalator_delivery_attempt",
        "escalator_ack_grant",
      ])
        assert.deepEqual(
          (await fixture.app.query(`SELECT id FROM ${table}`)).rows,
          [],
        );
      const original = await repository.transaction(scope, (tx) =>
        tx.incidents.get("incident"),
      );
      const data = Object.fromEntries(
        Object.entries({ ...original!, id: "denied" }).filter(
          ([key]) => key !== "workspaceId",
        ),
      );
      const connection = await fixture.app.connect();
      try {
        await connection.query("BEGIN");
        await connection.query(
          "SELECT set_config('app.workspace_id', 'foreign', true)",
        );
        assert.deepEqual(
          (
            await connection.query(
              "SELECT id FROM escalator_page WHERE workspace_id=$1",
              [scope],
            )
          ).rows,
          [],
        );
        await assert.rejects(
          connection.query(
            "INSERT INTO escalator_incident (workspace_id,id,data,service_id,environment_id) VALUES ($1,'denied',$2,'api','prod')",
            [scope, JSON.stringify(data)],
          ),
          { code: "42501" },
        );
      } finally {
        try {
          await connection.query("ROLLBACK");
        } finally {
          connection.release();
        }
      }
    } finally {
      await fixture.dispose();
    }
  },
);

// Same scenarios as Dashboard; each repository instance reads committed state.
pagingFailureScenarios(
  "standalone PostgreSQL paging failures",
  async () => {
    const fixture = await create();
    const reopen = () => new PostgresPagingRepository(fixture.app);
    return {
      repository: reopen(),
      work: new PostgresWorkStore(fixture.app),
      reopen,
      dispose: () => fixture.dispose(),
    };
  },
  options,
);

test(
  "PostgreSQL forDeliveries and cancelDeliveryWork page and cancel >1000 attempt receipts",
  options,
  async () => {
    const fixture = await create();
    try {
      const scope = workspaceIdSchema.parse("paging_1050");
      const repository = new PostgresPagingRepository(fixture.app);
      const work = new PostgresWorkStore(fixture.app);
      const deliveryIds = ["del-pg-a", "del-pg-b"];
      await repository.transaction(scope, async (tx) => {
        await seedPagingFixture(tx);
        const page = (await tx.pages.get("page"))!;
        await tx.steps.insert({
          id: "step-pg-batch",
          workspaceId: scope,
          pageId: page.id,
          logicalStepId: "fallback",
          dueAt: tx.now,
          recordedAt: tx.now,
          disposition: "dispatch",
          recipientIds: [
            responderIdSchema.parse("primary"),
            responderIdSchema.parse("peer"),
          ],
        });
        const deliveries = deliveryIds.map((id, i) => ({
          id,
          workspaceId: scope,
          pageId: page.id,
          stepId: "step-pg-batch",
          recipientId: responderIdSchema.parse(i === 0 ? "primary" : "peer"),
          contactId: `c-${i}`,
          secretId: "fixture-secret",
          channel: "webhook" as const,
          createdAt: tx.now,
        }));
        for (const d of deliveries) await tx.deliveries.insert(d);
        for (let i = 0; i < 525; i++) {
          for (const deliveryId of deliveryIds) {
            const attemptId = `${deliveryId}-att-${String(i).padStart(4, "0")}`;
            await tx.attempts.insert({
              id: attemptId,
              workspaceId: scope,
              deliveryId,
              attempt: i + 1,
              claimToken: `tok-${attemptId}`,
              startedAt: tx.now,
              finishedAt: null,
              outcome: "in_flight",
              providerReceiptId: null,
              completedAfterAcknowledgement: false,
              retryable: false,
              failureReason: null,
            });
            const jobId = pagingWorkId(scope, "receipt", deliveryId, attemptId);
            await tx.work.enqueue("job", {
              id: jobId,
              kind: "paging.receipt",
              idempotencyKey: jobId,
              dueAt: tx.now,
              payload: { attemptId },
            });
          }
        }
        await cancelDeliveryWork(tx, deliveries, true);
      });
      const claimed = await work.claim({
        workspaceId: scope,
        queue: "job",
        kinds: ["paging.receipt"],
        token: "check",
        leaseMs: 5000,
      });
      assert.equal(claimed, undefined);
    } finally {
      await fixture.dispose();
    }
  },
);
