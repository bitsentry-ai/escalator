import { z } from "zod";
import {
  acknowledgementGrantSchema,
  opaqueIdSchema,
  deliveryAttemptSchema,
  operationalIncidentSchema,
  operationalPageSchema,
  pageStepSchema,
  recipientDeliverySchema,
  type PageStep,
} from "../../contracts/index.js";
import {
  PersistenceError,
  type EntityRepository,
  type FoundationTransaction,
  type PageRequest,
} from "../ports/persistence.js";
import type { TransactionGuard } from "../ports/transaction-guard.js";
import type { PagingTransaction } from "./persistence.js";
import type {
  PagingRecordKind,
  PagingRecordMap,
  PagingRecordStore,
} from "./record-store.js";
import {
  validatePageReplacement,
  validateAttemptCompletion,
} from "./validation.js";

/** Both host adapters use these invariants with their scoped transactional storage. */
export function pagingTransaction(
  base: FoundationTransaction,
  store: PagingRecordStore,
  guard: TransactionGuard,
): PagingTransaction {
  const locked = new Set<string>();
  const insertedSteps = new Map<string, PageStep>();
  let workspaceVerified = false;
  const scope = base.workspaceId;
  async function ensureWorkspace(): Promise<void> {
    if (workspaceVerified) return;
    requireValue(await base.workspace.get());
    workspaceVerified = true;
  }
  function requireValue<T>(value: T | undefined): T {
    if (value === undefined) throw new PersistenceError("not_found");
    return value;
  }
  function validateQuery(query: PageRequest): void {
    if (
      !Number.isInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 100 ||
      (query.after !== undefined &&
        (typeof query.after !== "string" || query.after.length > 200))
    )
      throw new PersistenceError("invalid_page");
  }
  function forParent<K extends "steps" | "deliveries" | "attempts">(
    kind: K,
    parentId: string,
    query: PageRequest,
  ) {
    return guard.operation(() => {
      opaqueIdSchema.parse(parentId);
      validateQuery(query);
      return store.list(kind, query, parentId);
    });
  }
  function repository<K extends PagingRecordKind>(
    kind: K,
    schema: z.ZodType<PagingRecordMap[K]>,
    references: (value: PagingRecordMap[K]) => Promise<void>,
  ): EntityRepository<PagingRecordMap[K]> {
    return {
      get: (id) => guard.operation(() => store.get(kind, id)),
      list: (query) =>
        guard.operation(() => {
          validateQuery(query);
          return store.list(kind, query);
        }),
      insert: (input) =>
        guard.operation(async () => {
          const value = schema.parse(input);
          if (value.workspaceId !== scope)
            throw new PersistenceError("scope_violation");
          await ensureWorkspace();
          await references(value);
          await store.insert(kind, value);
        }),
    };
  }
  const incidents = repository(
    "incidents",
    operationalIncidentSchema,
    async (value) => {
      requireValue(await base.services.get(value.serviceId));
      requireValue(await base.environments.get(value.environmentId));
    },
  );
  const pages = repository("pages", operationalPageSchema, async (value) => {
    const incident = requireValue(await incidents.get(value.incidentId));
    if (incident.serviceId !== value.policy.serviceId)
      throw new PersistenceError("scope_violation");
    if (
      "deployment" in value.policy &&
      value.policy.deployment.mappedDeployerId !== null
    )
      requireValue(
        await base.responders.get(value.policy.deployment.mappedDeployerId),
      );
    if (value.revision !== 1 || value.state !== "open")
      throw new Error("Page must start open at revision one");
  });
  const steps = repository("steps", pageStepSchema, async (value) => {
    requireValue(await pages.get(value.pageId));
    const unique = [...new Set(value.recipientIds)];
    if (unique.length && base.responders.getMany) {
      const found = await base.responders.getMany(unique);
      for (const recipient of unique) requireValue(found.get(recipient));
    } else {
      for (const recipient of unique)
        requireValue(await base.responders.get(recipient));
    }
    insertedSteps.set(value.id, value);
  });
  const deliveries = repository(
    "deliveries",
    recipientDeliverySchema,
    async (value) => {
      const step = requireValue(
        insertedSteps.get(value.stepId) ?? (await steps.get(value.stepId)),
      );
      if (
        step.pageId !== value.pageId ||
        !step.recipientIds.includes(value.recipientId)
      )
        throw new PersistenceError("scope_violation");
    },
  );
  const attempts = repository(
    "attempts",
    deliveryAttemptSchema,
    async (value) => {
      requireValue(await deliveries.get(value.deliveryId));
      if (value.outcome !== "in_flight")
        throw new Error("Attempt must start in flight");
    },
  );
  const grants = repository(
    "grants",
    acknowledgementGrantSchema,
    async (value) => {
      const attempt = requireValue(await attempts.get(value.attemptId));
      const delivery = requireValue(await deliveries.get(attempt.deliveryId));
      if (
        delivery.pageId !== value.pageId ||
        delivery.recipientId !== value.recipientId
      )
        throw new PersistenceError("scope_violation");
    },
  );
  const enqueueInvestigation = store.enqueueInvestigation?.bind(store);
  return {
    ...base,
    ...(enqueueInvestigation
      ? {
          investigations: {
            enqueueForPage: (pageId: string) =>
              guard.operation(async () => {
                opaqueIdSchema.parse(pageId);
                const page = requireValue(
                  await store.get("pages", pageId, true),
                );
                const incident = requireValue(
                  await incidents.get(page.incidentId),
                );
                if (page.state !== "open" || incident.resolvedAt !== null)
                  throw new Error("Open page required for investigation");
                await enqueueInvestigation(incident);
              }),
          },
        }
      : {}),
    incidents: {
      ...incidents,
      resolve: (id, pageId) =>
        guard.operation(async () => {
          if (!locked.has(pageId)) throw new Error("Page lock required");
          const page = requireValue(await store.get("pages", pageId));
          if (
            page.incidentId !== id ||
            page.state !== "resolved" ||
            !page.resolvedAt
          )
            throw new Error("Resolved owning page required");
          const previous = requireValue(await store.get("incidents", id, true));
          if (previous.resolvedAt !== null) {
            if (previous.resolvedAt !== page.resolvedAt)
              throw new Error("Incident resolution cannot change");
            return previous;
          }
          const next = operationalIncidentSchema.parse({
            ...previous,
            resolvedAt: page.resolvedAt,
          });
          await store.replace("incidents", next);
          return next;
        }),
    },
    steps: { ...steps, forPage: (id, query) => forParent("steps", id, query) },
    deliveries: {
      ...deliveries,
      forPage: (id, query) => forParent("deliveries", id, query),
    },
    pages: {
      ...pages,
      lock: (id) =>
        guard.operation(async () => {
          const page = await store.get("pages", id, true);
          if (page) locked.add(id);
          return page;
        }),
      replace: (input, expectedRevision) =>
        guard.operation(async () => {
          const value = operationalPageSchema.parse(input);
          if (value.workspaceId !== scope)
            throw new PersistenceError("scope_violation");
          if (!locked.has(value.id)) throw new Error("Page lock required");
          const previous = await store.get("pages", value.id);
          if (!previous || previous.revision !== expectedRevision) return false;
          validatePageReplacement(previous, value);
          if (value.acknowledgedBy)
            requireValue(await base.responders.get(value.acknowledgedBy));
          await store.replace("pages", value);
          return true;
        }),
    },
    attempts: {
      ...attempts,
      forDelivery: (id, query) => forParent("attempts", id, query),
      forDeliveries: (deliveryIds, query) =>
        guard.operation(() => {
          if (
            deliveryIds.length > 100 ||
            !Number.isInteger(query.limit) ||
            query.limit < 1 ||
            query.limit > 1000
          )
            throw new PersistenceError("invalid_page");
          for (const id of deliveryIds) opaqueIdSchema.parse(id);
          if (query.after) {
            opaqueIdSchema.parse(query.after.deliveryId);
            opaqueIdSchema.parse(query.after.id);
          }
          if (!deliveryIds.length)
            return Promise.resolve({ items: [], next: null });
          return store.listAttemptsForDeliveries(deliveryIds, query);
        }),
      finish: (input) =>
        guard.operation(async () => {
          const value = deliveryAttemptSchema.parse(input);
          if (value.workspaceId !== scope)
            throw new PersistenceError("scope_violation");
          const previous = await store.get("attempts", value.id, true);
          if (
            !previous ||
            previous.claimToken !== value.claimToken ||
            previous.outcome !== "in_flight"
          )
            return false;
          validateAttemptCompletion(previous, value);
          await store.replace("attempts", value);
          return true;
        }),
    },
    grants: {
      ...grants,
      findValid: (tokenDigest) =>
        guard.operation(() => {
          acknowledgementGrantSchema.shape.tokenDigest.parse(tokenDigest);
          return store.findGrant(tokenDigest);
        }),
    },
  };
}
