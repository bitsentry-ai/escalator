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

function insert(
  table: string,
  columns: Record<string, unknown>,
  data: Record<string, unknown>,
): [string, unknown[]] {
  const keys = Object.keys(columns);
  const values = keys.map((_, index) => `$${index + 2}`).join(",");
  return [
    `INSERT INTO ${table} (workspace_id,${keys.join(",")},data) VALUES ($1,${values},$${keys.length + 2}::jsonb)`,
    [...Object.values(columns), JSON.stringify(data)],
  ];
}
function camel(column: string) {
  return column.replace(/_([a-z])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
}
/** One enabled and one disabled row, with data mirroring the checked columns. */
function pair(
  table: string,
  prefix: string,
  columns: (enabled: boolean) => Record<string, unknown>,
  extra: (enabled: boolean) => Record<string, unknown> = () => ({}),
): [string, unknown[]][] {
  return [true, false].map((enabled) => {
    const id = `${prefix}-${enabled ? "on" : "off"}`;
    const row = { id, ...columns(enabled) };
    const data = Object.fromEntries(
      Object.entries(row).map(([key, value]) => [camel(key), value]),
    );
    return insert(table, row, { ...data, ...extra(enabled), enabled });
  });
}
function total(value: unknown): number {
  if (typeof value === "number") return value;
  if (!value || typeof value !== "object") return 0;
  return Object.values(value).reduce<number>(
    (sum, item) => sum + total(item),
    0,
  );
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
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
      const scope = { service_id: "api", environment_id: "prod" };
      const watched = (enabled: boolean) => ({
        source_id: `source-${enabled ? "on" : "off"}`,
        ...scope,
        version: 1,
      });
      const attempt = (
        id: string,
        delivery: string,
        number: number,
        outcome: string,
        failureReason?: string,
      ) =>
        insert(
          "escalator_delivery_attempt",
          { id, delivery_id: delivery, attempt: number },
          {
            id,
            deliveryId: delivery,
            attempt: number,
            claimToken: id,
            startedAt: now,
            finishedAt: now,
            outcome,
            providerReceiptId: null,
            completedAfterAcknowledgement: false,
            ...(failureReason ? { retryable: false, failureReason } : {}),
          },
        );
      const page = (id: string, fields: Record<string, unknown>) =>
        insert(
          "escalator_page",
          { id, incident_id: "incident", revision: 1 },
          {
            id,
            incidentId: "incident",
            revision: 1,
            createdAt: ago(120_000),
            ...fields,
          },
        );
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
        attempt("attempt-2", "delivery", 2, "failed", "secret_unavailable"),
        [
          "INSERT INTO escalator_environment (workspace_id,id,name,key,is_production,created_at,updated_at) VALUES ($1,'stage','Stage','stage',false,now(),now())",
          [],
        ],
        ...pair(
          "escalator_contact",
          "contact",
          () => ({ responder_id: "primary", secret_id: "hook", version: 1 }),
          () => ({ channel: "webhook" }),
        ),
        ...pair("escalator_schedule", "schedule", () => ({
          service_id: "api",
          version: 1,
        })),
        ...pair("escalator_policy", "policy", () => ({
          service_id: "api",
          version: 1,
          primary_schedule_id: "schedule-on",
          peer_schedule_id: "schedule-on",
        })),
        ...pair(
          "escalator_signal_source",
          "source",
          () => ({ ...scope, version: 1 }),
          (enabled) => ({
            kind: enabled ? "generic" : "sentry",
            updatedAt: now,
          }),
        ),
        ...pair("escalator_probe", "probe", watched, () => ({
          updatedAt: now,
        })),
        ...pair("escalator_heartbeat_probe", "heartbeat", watched),
        ...pair("escalator_metric_monitor", "metric", watched),
        ...pair("escalator_deploy_target", "target", (enabled) => ({
          service_id: "api",
          environment_id: enabled ? "prod" : "stage",
          policy_id: "policy-on",
          revision: 1,
        })),
        [
          "INSERT INTO escalator_investigation_settings (workspace_id,id,service_id,environment_id,revision,enabled,data) VALUES ($1,'investigate','api','prod',1,true,$2::jsonb)",
          [
            JSON.stringify({
              enabled: true,
              profile: {
                id: "investigate",
                revision: 1,
                scope: { serviceId: "api", environmentId: "prod" },
              },
            }),
          ],
        ],
        insert(
          "escalator_incident",
          { id: "incident-old", service_id: "api", environment_id: "prod" },
          {
            id: "incident-old",
            serviceId: "api",
            environmentId: "prod",
            openedAt: ago(40 * 86_400_000),
          },
        ),
        page("page-ack", { state: "acknowledged", acknowledgedAt: now }),
        page("page-out", { state: "exhausted" }),
        insert(
          "escalator_delivery",
          {
            id: "delivery-retried",
            page_id: "page",
            step_id: "step",
            recipient_id: "peer",
          },
          {
            id: "delivery-retried",
            pageId: "page",
            stepId: "step",
            recipientId: "peer",
            channel: "pushover",
            createdAt: now,
          },
        ),
        attempt("retried-1", "delivery-retried", 1, "failed", "unknown"),
        attempt("retried-2", "delivery-retried", 2, "accepted"),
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
      assert.equal(Object.values(setup).every(Boolean), true);
      const configuration = diagnosticsSectionSchemas.configuration.parse(
        report.configuration,
      );
      assert.deepEqual(
        { ...configuration, contactsByChannel: {}, signalSourcesByKind: {} },
        {
          services: 1,
          environments: 2,
          responders: { administrator: 0, responder: 2, viewer: 0 },
          contactsByChannel: {},
          schedules: 1,
          enabledPolicies: 1,
          signalSourcesByKind: {},
          probes: 1,
          heartbeats: 1,
          metricMonitors: 1,
          deployTargets: 1,
          investigationConfigured: true,
        },
      );
      assert.equal(total(configuration.contactsByChannel), 1);
      assert.equal(configuration.contactsByChannel.webhook, 1);
      assert.equal(total(configuration.signalSourcesByKind), 1);
      assert.equal(configuration.signalSourcesByKind.generic, 1);
      const activity = diagnosticsSectionSchemas.activity.parse(
        report.activity,
      );
      assert.equal(activity.incidentsOpened, 1);
      assert.deepEqual(activity.pagesByState, {
        open: 1,
        exhausted: 1,
        acknowledged: 1,
        resolved: 0,
      });
      assert.deepEqual(activity.attemptsByChannel.pushover, {
        in_flight: 1,
        accepted: 1,
        failed: 2,
        unknown: 0,
      });
      assert.deepEqual(activity.timeToAcknowledge, {
        under1m: 0,
        under5m: 1,
        under15m: 0,
        under1h: 0,
        over1h: 0,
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
      assert.equal(activity.lastAcknowledgement, "day");
      const attention = diagnosticsSectionSchemas.attention.parse(
        report.attention,
      );
      assert.deepEqual(attention.failedDeliveries.pushover, {
        invalid_configuration: 0,
        secret_unavailable: 1,
        provider_rejected: 0,
        unknown: 0,
      });
      assert.equal(total(attention.failedDeliveries), 1);
      assert.equal(attention.uncoveredSteps, 1);
      assert.equal(attention.exhaustedPages, 1);
      assert.equal(attention.failedWork["paging.step"], 1);
      assert.equal(attention.failedWork["health.watchdog"], 1);
      assert.equal(attention.failedWork["paging.send"], 1);
      assert.equal(attention.failedWork.other, 0);

      const other = await reader.read(b, new AbortController().signal);
      assert.equal(
        Object.values(diagnosticsSectionSchemas.setup.parse(other.setup)).some(
          Boolean,
        ),
        false,
      );
      const otherConfiguration = diagnosticsSectionSchemas.configuration.parse(
        other.configuration,
      );
      assert.equal(total(otherConfiguration), 0);
      assert.equal(otherConfiguration.investigationConfigured, false);
      const otherActivity = diagnosticsSectionSchemas.activity.parse(
        other.activity,
      );
      assert.equal(total({ ...otherActivity, windowDays: 0 }), 0);
      assert.equal(otherActivity.lastIncident, "none");
      assert.equal(otherActivity.lastAcknowledgement, "none");
      const otherAttention = diagnosticsSectionSchemas.attention.parse(
        other.attention,
      );
      assert.equal(total({ ...otherAttention, windowDays: 0 }), 0);
    } finally {
      await fixture.dispose();
    }
  },
);
