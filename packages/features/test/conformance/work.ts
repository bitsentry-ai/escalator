import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  workspaceIdSchema,
  workspaceSchema,
  type WorkspaceId,
} from "@bitsentry-escalator/features/contracts";
import type {
  FoundationRepository,
  DurableWorkStore,
  WorkLease,
  WorkIntent,
} from "@bitsentry-escalator/features/application";
import { DurableWorkRunner } from "@bitsentry-escalator/features/application";
export interface WorkFixture {
  committed(lease: WorkLease): Promise<boolean>;
  repository: FoundationRepository;
  store: DurableWorkStore;
  reopen(): DurableWorkStore;
  expire(lease: WorkLease): Promise<void>;
  forceDue(lease: WorkLease): Promise<void>;
  dispose(): Promise<void>;
}
export function workConformance(
  name: string,
  create: () => Promise<WorkFixture>,
  options: {
    skip?: string;
    register?: (title: string, run: () => Promise<void>) => unknown;
  } = {},
) {
  const register =
    options.register ??
    ((title: string, run: () => Promise<void>) =>
      test(title, { skip: options.skip }, run));
  function scenario(
    title: string,
    run: (fixture: WorkFixture, scope: WorkspaceId) => Promise<void>,
  ) {
    register(`${name}: ${title}`, async () => {
      const fixture = await create();
      const scope = workspaceIdSchema.parse(`work_${randomUUID()}`);
      try {
        await fixture.repository.transaction(scope, async (tx) => {
          await tx.workspace.insert(
            workspaceSchema.parse({
              id: scope,
              name: "Work fixture",
              createdAt: tx.now,
              updatedAt: tx.now,
            }),
          );
        });
        await run(fixture, scope);
      } finally {
        await fixture.dispose();
      }
    });
  }
  const claim = (
    fixture: WorkFixture,
    scope: WorkspaceId,
    store = fixture.store,
  ) =>
    store.claim({
      workspaceId: scope,
      queue: "outbox",
      kinds: ["send"],
      token: randomUUID(),
      leaseMs: 5000,
    });
  const enqueue = (fixture: WorkFixture, scope: WorkspaceId) =>
    fixture.repository.transaction(scope, (tx) =>
      tx.work.enqueue("outbox", {
        id: "intent_1",
        kind: "send",
        idempotencyKey: "logical_delivery",
        payload: { pageId: "page_1" },
        dueAt: tx.now,
      }),
    );
  scenario(
    "a send waits for the earlier steps of its page but not for other pages",
    async (fixture, scope) => {
      await fixture.repository.transaction(scope, async (tx) => {
        for (const [id, pageId, age] of [
          ["first", "page_1", 3000],
          ["second", "page_1", 2000],
          ["other", "page_2", 1000],
        ] as const)
          await tx.work.enqueue("outbox", {
            id,
            kind: "send",
            idempotencyKey: id,
            payload: { pageId },
            dueAt: new Date(Date.parse(tx.now) - age).toISOString(),
          });
      });
      const claims = await Promise.all([1, 2, 3].map(() => claim(fixture, scope)));
      const first = claims.find((lease) => lease?.id === "first");
      assert.ok(first);
      assert.ok(claims.every((lease) => lease?.id !== "second"));
      assert.ok(claims.some((lease) => lease?.id === "other"));
      assert.equal(await claim(fixture, scope), undefined);
      await fixture.store.settle(first, {
        state: "retry",
        delayMs: 60_000,
        outcome: "unknown",
      });
      // Its retry is due before the second step again, but holds nothing back.
      await fixture.forceDue(first);
      const rest = [await claim(fixture, scope), await claim(fixture, scope)];
      assert.deepEqual(rest.map((lease) => lease?.id).sort(), [
        "first",
        "second",
      ]);
    },
  );
  scenario(
    "claim is visible outside its transaction before handler I/O",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const runner = new DurableWorkRunner(
        fixture.store,
        {
          job: new Map(),
          outbox: new Map([
            [
              "send",
              async (lease) => {
                assert.equal(await fixture.committed(lease), true);
                return {
                  state: "completed" as const,
                  outcome: "accepted" as const,
                };
              },
            ],
          ]),
        },
        {
          leaseMs: 20_000,
          timeoutMs: 10_000,
          maxAttempts: 3,
          retryBaseMs: 1000,
          retryMaxMs: 60_000,
          token: randomUUID,
          random: () => 0.5,
        },
      );
      assert.equal(await runner.runOne(scope, "outbox"), "completed");
    },
  );
  scenario(
    "failed surrounding transaction rolls back durable intent",
    async (fixture, scope) => {
      await assert.rejects(
        fixture.repository.transaction(scope, async (tx) => {
          await tx.work.enqueue("outbox", {
            id: "intent_1",
            kind: "send",
            idempotencyKey: "logical_delivery",
            payload: {},
            dueAt: tx.now,
          });
          throw new Error("rollback");
        }),
        /rollback/,
      );
      assert.equal(await claim(fixture, scope), undefined);
    },
  );
  scenario(
    "idempotency retains one original intent and payload",
    async (fixture, scope) => {
      assert.equal(await enqueue(fixture, scope), "inserted");
      assert.equal(
        await fixture.repository.transaction(scope, (tx) =>
          tx.work.enqueue("outbox", {
            id: "replacement",
            kind: "send",
            idempotencyKey: "logical_delivery",
            payload: { pageId: "wrong" },
            dueAt: tx.now,
          }),
        ),
        "duplicate",
      );
      const lease = await claim(fixture, scope);
      assert.ok(lease);
      assert.equal(lease.id, "intent_1");
      assert.deepEqual(lease.payload, { pageId: "page_1" });
      assert.equal(
        await fixture.store.settle(lease, {
          state: "completed",
          outcome: "accepted",
        }),
        true,
      );
      assert.equal(await claim(fixture, scope), undefined);
    },
  );
  scenario(
    "due peek reports claimable kinds without claiming them",
    async (fixture, scope) => {
      const peek = () => {
        assert.ok(fixture.store.due);
        return fixture.store.due({
          workspaceId: scope,
          queue: "outbox",
          kinds: ["other", "send"],
          limit: 4,
        });
      };
      assert.deepEqual(await peek(), []);
      await enqueue(fixture, scope);
      assert.deepEqual(await peek(), [{ kind: "send", count: 1 }]);
      const first = await claim(fixture, scope);
      assert.ok(first);
      assert.deepEqual(await peek(), []);
      await fixture.expire(first);
      assert.deepEqual(await peek(), [{ kind: "send", count: 1 }]);
      assert.ok(await claim(fixture, scope));
    },
  );
  scenario(
    "expired lease cannot complete even before another claimant exists",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const first = await claim(fixture, scope);
      assert.ok(first);
      await fixture.expire(first);
      assert.equal(
        await fixture.store.settle(first, {
          state: "completed",
          outcome: "accepted",
        }),
        false,
      );
      const reopened = fixture.reopen();
      const next = await claim(fixture, scope, reopened);
      assert.ok(next);
      assert.equal(next.attempt, 2);
      assert.notEqual(next.token, first.token);
      assert.equal(
        await fixture.store.settle(first, {
          state: "completed",
          outcome: "accepted",
        }),
        false,
      );
      assert.equal(
        await reopened.settle(next, {
          state: "completed",
          outcome: "accepted",
        }),
        true,
      );
    },
  );
  scenario(
    "two restarted claimants reclaim an expired lease only once",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const first = await claim(fixture, scope);
      assert.ok(first);
      await fixture.expire(first);
      const leases = await Promise.all([
        claim(fixture, scope, fixture.reopen()),
        claim(fixture, scope, fixture.reopen()),
      ]);
      assert.equal(leases.filter(Boolean).length, 1);
    },
  );
  scenario(
    "cancellation stops pending work and fences an in-flight completion",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const active = await claim(fixture, scope);
      assert.ok(active);
      await fixture.repository.transaction(scope, async (tx) => {
        await tx.work.enqueue("outbox", {
          id: "pending",
          kind: "send",
          idempotencyKey: "pending_delivery",
          payload: {},
          dueAt: tx.now,
        });
        assert.equal(
          await tx.work.cancel("outbox", ["intent_1", "pending"]),
          2,
        );
      });
      assert.equal(await claim(fixture, scope), undefined);
      assert.equal(
        await fixture.store.settle(active, {
          state: "completed",
          outcome: "accepted",
        }),
        false,
      );
    },
  );
  scenario(
    "future deadlines cannot be claimed and invalid writes poison the transaction",
    async (fixture, scope) => {
      await fixture.repository.transaction(scope, (tx) =>
        tx.work.enqueue("outbox", {
          id: "future",
          kind: "send",
          idempotencyKey: "future",
          payload: {},
          dueAt: new Date(Date.parse(tx.now) + 86_400_000).toISOString(),
        }),
      );
      assert.equal(await claim(fixture, scope), undefined);
      await assert.rejects(
        fixture.repository.transaction(scope, async (tx) => {
          await assert.rejects(
            tx.work.enqueue("outbox", { id: "", kind: "send" } as WorkIntent),
          );
        }),
      );
    },
  );
  scenario(
    "claims and completion stay scoped even when IDs coincide",
    async (fixture, scope) => {
      const other = workspaceIdSchema.parse(`other_${randomUUID()}`);
      await fixture.repository.transaction(other, async (tx) => {
        await tx.workspace.insert(
          workspaceSchema.parse({
            id: other,
            name: "Other",
            createdAt: tx.now,
            updatedAt: tx.now,
          }),
        );
        await tx.work.enqueue("outbox", {
          id: "intent_1",
          kind: "send",
          idempotencyKey: "logical_delivery",
          payload: { pageId: "other" },
          dueAt: tx.now,
        });
      });
      await enqueue(fixture, scope);
      const own = await claim(fixture, scope);
      const foreign = await claim(fixture, other);
      assert.ok(own && foreign);
      assert.deepEqual(own.payload, { pageId: "page_1" });
      assert.deepEqual(foreign.payload, { pageId: "other" });
      assert.equal(
        await fixture.store.settle(
          { ...own, workspaceId: other },
          { state: "completed", outcome: "accepted" },
        ),
        false,
      );
      assert.equal(
        await fixture.store.settle(foreign, {
          state: "completed",
          outcome: "accepted",
        }),
        true,
      );
    },
  );
  scenario(
    "job priority and allowed kinds govern claims independently of the outbox",
    async (fixture, scope) => {
      await fixture.repository.transaction(scope, async (tx) => {
        for (const [id, kind, priority] of [
          ["low", "page.step", 1],
          ["high", "page.step", 10],
          ["probe", "probe.run", 100],
        ] as const) {
          await tx.work.enqueue("job", {
            id,
            kind,
            priority,
            idempotencyKey: id,
            payload: {},
            dueAt: tx.now,
          });
        }
      });
      const first = await fixture.store.claim({
        workspaceId: scope,
        queue: "job",
        kinds: ["page.step"],
        token: randomUUID(),
        leaseMs: 5000,
      });
      assert.equal(first?.id, "high");
      assert.equal(await claim(fixture, scope), undefined);
    },
  );
  scenario(
    "transaction claim fence uses stored payload and rejects foreign scope",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const lease = (await claim(fixture, scope))!;
      assert.ok(lease);
      await fixture.repository.transaction(scope, async (tx) => {
        const persisted = await tx.work.lockClaim({
          ...lease,
          kind: "forged",
          payload: { pageId: "forged" },
          attempt: 999,
          dueAt: "2099-01-01T00:00:00.000Z",
          leaseExpiresAt: "2099-01-01T00:00:00.000Z",
        });
        assert.deepEqual(persisted, lease);
        assert.equal(
          await tx.work.lockClaim({ ...lease, token: "wrong" }),
          undefined,
        );
      });
      await assert.rejects(
        fixture.repository.transaction(scope, (tx) =>
          tx.work.lockClaim({
            ...lease,
            workspaceId: workspaceIdSchema.parse("foreign"),
          }),
        ),
      );
    },
  );
  scenario(
    "expired or replaced claim cannot authorize domain writes",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const first = (await claim(fixture, scope))!;
      await fixture.expire(first);
      await fixture.repository.transaction(scope, async (tx) => {
        assert.equal(await tx.work.lockClaim(first), undefined);
      });
      const next = (await claim(fixture, scope))!;
      await fixture.repository.transaction(scope, async (tx) => {
        assert.equal(await tx.work.lockClaim(first), undefined);
        assert.deepEqual(await tx.work.lockClaim(next), next);
      });
    },
  );
  scenario(
    "cancellation and settlement revoke the transaction claim fence",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const lease = (await claim(fixture, scope))!;
      await fixture.repository.transaction(scope, async (tx) => {
        assert.ok(await tx.work.lockClaim(lease));
        await tx.work.cancel("outbox", [lease.id]);
        assert.equal(await tx.work.lockClaim(lease), undefined);
      });
      await fixture.repository.transaction(scope, (tx) =>
        tx.work.enqueue("outbox", {
          id: "second",
          kind: "send",
          idempotencyKey: "second",
          payload: {},
          dueAt: tx.now,
        }),
      );
      const second = (await claim(fixture, scope))!;
      assert.equal(
        await fixture.store.settle(second, {
          state: "completed",
          outcome: "accepted",
        }),
        true,
      );
      await fixture.repository.transaction(scope, async (tx) => {
        assert.equal(await tx.work.lockClaim(second), undefined);
      });
    },
  );
  scenario(
    "normal job waits reschedule durably and reset consecutive failure attempts",
    async (fixture, scope) => {
      await fixture.repository.transaction(scope, (tx) =>
        tx.work.enqueue("job", {
          id: "receipt",
          kind: "receipt.poll",
          idempotencyKey: "receipt",
          payload: {},
          dueAt: tx.now,
        }),
      );
      const next = () =>
        fixture.store.claim({
          workspaceId: scope,
          queue: "job",
          kinds: ["receipt.poll"],
          token: randomUUID(),
          leaseMs: 5000,
        });
      const first = (await next())!;
      await fixture.expire(first);
      const recovered = (await next())!;
      assert.equal(recovered.attempt, 2);
      assert.equal(
        await fixture.store.settle(recovered, {
          state: "wait",
          delayMs: 60_000,
        }),
        true,
      );
      assert.equal(await next(), undefined);
      assert.equal(
        await fixture.store.settle(recovered, { state: "completed" }),
        false,
      );
      await fixture.forceDue(recovered);
      const resumed = (await next())!;
      assert.equal(resumed.attempt, 1);
      assert.notEqual(resumed.token, recovered.token);
      assert.equal(
        await fixture.store.settle(recovered, {
          state: "wait",
          delayMs: 60_000,
        }),
        false,
      );
      assert.equal(
        await fixture.store.settle(resumed, { state: "wait", delayMs: 60_000 }),
        true,
      );
      await fixture.repository.transaction(scope, (tx) =>
        tx.work.cancel("job", [resumed.id]),
      );
      await fixture.forceDue(resumed);
      assert.equal(await next(), undefined);
    },
  );
  scenario(
    "outbox sends cannot reset their failure budget through normal waits",
    async (fixture, scope) => {
      await enqueue(fixture, scope);
      const lease = (await claim(fixture, scope))!;
      await assert.rejects(
        fixture.store.settle(lease, { state: "wait", delayMs: 5000 }),
      );
      assert.equal(await fixture.committed(lease), true);
    },
  );
}
