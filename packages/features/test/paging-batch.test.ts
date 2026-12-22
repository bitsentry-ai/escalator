import test from "node:test";
import assert from "node:assert/strict";
import {
  escalationPolicySchema,
  responderIdSchema,
  workspaceIdSchema,
} from "../src/contracts/index.js";
import { defaultEscalationPolicy } from "../src/domain/escalation/ladder.js";
import { PageAdvancement } from "../src/application/paging/advance.js";
import { cancelDeliveryWork } from "../src/application/paging/cancel.js";
import { openPageInTransaction } from "../src/application/paging/create-page.js";
import { pagingWorkId } from "../src/application/paging/work-ids.js";
import { MemoryConfigurationRepository } from "./conformance/memory-configuration.js";
import { seedPagingFixture } from "./conformance/paging.js";

const ws = workspaceIdSchema.parse("ws-batch");
const otherWs = workspaceIdSchema.parse("ws-other");

test("cancelDeliveryWork chunks >1000 attempt receipts without exceeding work cancel limit", async () => {
  const now = new Date("2026-10-01T00:00:00.000Z");
  const repo = new MemoryConfigurationRepository({ now: () => now });
  const deliveryIds = ["del-a", "del-b"];
  await repo.transaction(ws, async (tx) => {
    await seedPagingFixture(tx);
    const page = (await tx.pages.get("page"))!;
    await tx.steps.insert({
      id: "step-batch",
      workspaceId: ws,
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
      workspaceId: ws,
      pageId: page.id,
      stepId: "step-batch",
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
          workspaceId: ws,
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
        const jobId = pagingWorkId(ws, "receipt", deliveryId, attemptId);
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
  const claimed = await repo.paging.foundation.claim({
    workspaceId: ws,
    queue: "job",
    kinds: ["paging.receipt"],
    token: "check",
    leaseMs: 5000,
  });
  assert.equal(claimed, undefined);
});

test("batched advance routing skips disabled responders before contact validation", async () => {
  let now = new Date("2026-10-01T00:00:00.000Z");
  const repo = new MemoryConfigurationRepository({ now: () => now });
  const disabledId = responderIdSchema.parse("disabled-resp");
  const enabledId = responderIdSchema.parse("primary");
  const peerId = responderIdSchema.parse("peer");
  await repo.transaction(ws, async (tx) => {
    await seedPagingFixture(tx);
    await tx.responders.insert({
      id: disabledId,
      workspaceId: ws,
      hostUserId: "u-disabled",
      displayName: "Disabled",
      timeZone: "UTC",
      role: "responder",
      enabled: false,
      createdAt: tx.now,
      updatedAt: tx.now,
    });
    const basePolicy = (await tx.pages.get("page"))!.policy;
    const policy = escalationPolicySchema.parse({
      ...defaultEscalationPolicy(escalationPolicySchema.parse(basePolicy)),
      fallbackResponderIds: [disabledId, enabledId, peerId],
    });
    const incident = (await tx.incidents.get("incident"))!;
    await openPageInTransaction(tx, {
      incident: {
        id: "inc-adv",
        serviceId: policy.serviceId,
        environmentId: incident.environmentId,
        severity: "critical",
        title: "API unavailable",
      },
      policy,
    });
  });
  now = new Date("2026-10-01T00:17:01.000Z");
  let sawBatch = false;
  const wrappedRepo = {
    transaction<T>(
      scope: typeof ws,
      work: Parameters<typeof repo.transaction<T>>[1],
    ): Promise<T> {
      return repo.transaction(scope, (tx) =>
        work({
          ...tx,
          routing: {
            schedule: async () => undefined,
            contacts: tx.routing.contacts,
            contactsFor: async (ids) => {
              sawBatch = true;
              assert.deepEqual(ids, [enabledId, peerId]);
              return new Map([
                [
                  enabledId,
                  [
                    {
                      id: "c-ok",
                      workspaceId: ws,
                      responderId: enabledId,
                      channel: "webhook",
                      secretId: "fixture-secret",
                      priority: 1,
                      enabled: true,
                    },
                  ],
                ],
                [
                  peerId,
                  [
                    {
                      id: "c-peer",
                      workspaceId: ws,
                      responderId: peerId,
                      channel: "webhook",
                      secretId: "fixture-secret",
                      priority: 1,
                      enabled: true,
                    },
                  ],
                ],
                [
                  disabledId,
                  [
                    {
                      id: "c-bad",
                      workspaceId: otherWs,
                      responderId: disabledId,
                      channel: "webhook",
                      secretId: "fixture-secret",
                      priority: 1,
                      enabled: true,
                    },
                  ],
                ],
              ]);
            },
          },
        }),
      );
    },
  };
  const adv = new PageAdvancement(wrappedRepo);
  let lease = await repo.paging.foundation.claim({
    workspaceId: ws,
    queue: "job",
    kinds: ["paging.step"],
    token: "adv-tok",
    leaseMs: 5000,
  });
  assert.ok(lease);
  while (lease) {
    const result = await adv.advance(lease);
    assert.deepEqual(result, { state: "completed" });
    await repo.paging.foundation.settle(lease, result);
    lease = await repo.paging.foundation.claim({
      workspaceId: ws,
      queue: "job",
      kinds: ["paging.step"],
      token: "adv-tok",
      leaseMs: 5000,
    });
  }
  assert.equal(sawBatch, true);
  const audits = await repo.transaction(ws, (tx) =>
    tx.audit.list({ limit: 50 }),
  );
  assert.equal(
    audits.items.some((a) => a.action === "paging.contact_skipped"),
    false,
  );
});
