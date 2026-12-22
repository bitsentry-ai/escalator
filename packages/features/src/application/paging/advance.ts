import { z } from "zod";
import {
  opaqueIdSchema,
  type ResponderId,
  type OperationalPage,
  type PagingContact,
  pagingContactSchema,
  hasCapability,
  type EscalationStep,
} from "../../contracts/index.js";
import { resolveSchedule } from "../../domain/schedule/resolve.js";
import { escalationSteps } from "../../domain/escalation/ladder.js";
import type { WorkLease, WorkResult } from "../jobs/ports.js";
import type { DispatchRepository, DispatchTransaction } from "./routing.js";
import { isClosed } from "./cancel.js";
import { pagingWorkId } from "./work-ids.js";
const payloadSchema = z.strictObject({
  pageId: opaqueIdSchema,
  logicalStepId: opaqueIdSchema,
});
async function enqueueDelivery(
  tx: DispatchTransaction,
  pageId: string,
  stepId: string,
  dueAt: string,
  route: { responderId: ResponderId; contact: PagingContact },
): Promise<void> {
  const deliveryId = pagingWorkId(
    tx.workspaceId,
    "delivery",
    stepId,
    route.responderId,
  );
  await tx.deliveries.insert({
    id: deliveryId,
    workspaceId: tx.workspaceId,
    pageId,
    stepId,
    recipientId: route.responderId,
    contactId: route.contact.id,
    secretId: route.contact.secretId,
    channel: route.contact.channel,
    createdAt: tx.now,
  });
  const id = pagingWorkId(tx.workspaceId, "send", deliveryId);
  await tx.work.enqueue("outbox", {
    id,
    kind: "paging.send",
    idempotencyKey: id,
    payload: {
      pageId,
      deliveryId,
      secretId: route.contact.secretId,
      approvedSecretIds: [route.contact.secretId],
    },
    // Late pages queue in the order of the policy.
    dueAt,
  });
}
/**
 * The responder's parsed, distinct contacts. A contact from another workspace or responder is corrupt data and fails
 * the step; an unreadable or duplicate one is skipped with an audit record.
 */
async function validContacts(
  tx: DispatchTransaction,
  id: ResponderId,
  stepWorkId: string,
  rawContacts?: readonly unknown[],
): Promise<PagingContact[]> {
  const candidates: PagingContact[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const raw of rawContacts ?? (await tx.routing.contacts(id))) {
    index++;
    const parsed = pagingContactSchema.strip().safeParse(raw);
    // A contact from another workspace or responder is corrupt data: fail the step loudly.
    if (
      parsed.success &&
      (parsed.data.workspaceId !== tx.workspaceId ||
        parsed.data.responderId !== id)
    )
      throw new Error("Invalid contact scope");
    if (!parsed.success || seen.has(parsed.data.id)) {
      await tx.audit.append({
        id: pagingWorkId(
          tx.workspaceId,
          "invalid-contact",
          stepWorkId,
          id,
          String(index),
        ),
        workspaceId: tx.workspaceId,
        actor: { kind: "system", component: "paging" },
        action: "paging.contact_skipped",
        subjectType: "responder",
        subjectId: id,
        recordedAt: tx.now,
        metadata: { reason: "invalid_contact" },
      });
      continue;
    }
    seen.add(parsed.data.id);
    candidates.push(parsed.data);
  }
  return candidates;
}
/** Each step pages its own people at its deadline, however late, and never touches the pages of another step. */
export class PageAdvancement {
  constructor(private readonly repository: DispatchRepository) {}
  async advance(lease: WorkLease): Promise<WorkResult> {
    const hint = payloadSchema.parse(lease.payload);
    return this.repository.transaction(lease.workspaceId, async (tx) => {
      const page = await tx.pages.lock(hint.pageId);
      if (!page) throw new Error("Paging job references a missing page");
      const claimed = await tx.work.lockClaim(lease);
      if (!claimed) return { state: "completed" };
      const payload = payloadSchema.parse(claimed.payload);
      const steps = escalationSteps(page.policy, page.createdAt);
      const index = steps.findIndex(
        (step) => step.id === payload.logicalStepId,
      );
      const step = steps[index];
      if (
        claimed.queue !== "job" ||
        claimed.kind !== "paging.step" ||
        payload.pageId !== page.id ||
        !step ||
        claimed.id !== pagingWorkId(tx.workspaceId, "step", page.id, step.id)
      )
        throw new Error("Invalid paging claim");
      const recordId = pagingWorkId(
        tx.workspaceId,
        "step-record",
        page.id,
        step.id,
      );
      if (isClosed(page) || (await tx.steps.get(recordId)))
        return { state: "completed" };
      const early = Date.parse(step.dueAt) - Date.parse(tx.now);
      if (early > 0)
        return { state: "retry", delayMs: Math.min(3_600_000, early) };
      // Fallback steps page the same people, so of the late ones only the newest is sent.
      const next = steps[index + 1];
      const repeated =
        step.target === "fallback" &&
        next.target === "fallback" &&
        Date.parse(next.dueAt) <= Date.parse(tx.now);
      const routes = repeated
        ? []
        : await this.stepRoutes(tx, page, step, lease.id);
      const unrouted = repeated ? "skipped" : "uncovered";
      await tx.steps.insert({
        id: recordId,
        workspaceId: tx.workspaceId,
        pageId: page.id,
        logicalStepId: step.id,
        dueAt: step.dueAt,
        recordedAt: tx.now,
        disposition: routes.length ? "dispatch" : unrouted,
        recipientIds: routes.map((route) => route.responderId),
      });
      for (const route of routes)
        await enqueueDelivery(tx, page.id, recordId, step.dueAt, route);
      if (page.state === "open" && index >= page.policy.steps.length - 1) {
        if (
          !(await tx.pages.replace(
            { ...page, state: "exhausted", revision: page.revision + 1 },
            page.revision,
          ))
        )
          throw new Error("Locked page revision changed");
      }
      return { state: "completed" };
    });
  }
  /** The people the step pages, each with one contact; none leaves the step uncovered. */
  private async stepRoutes(
    tx: DispatchTransaction,
    page: OperationalPage,
    step: EscalationStep,
    leaseId: string,
  ) {
    const ids = await this.recipients(tx, page, step.target, step.dueAt);
    const requireAck =
      "deployment" in page.policy && step.target !== "operator";
    const routes = await this.routes(tx, ids, requireAck, leaseId);
    if (step.target !== "deployer" || routes.length > 0) return routes;
    // No usable mapped contact: do not wait for the independent fallback deadline.
    return this.routes(
      tx,
      page.policy.fallbackResponderIds,
      true,
      `${leaseId}:fallback`,
    );
  }
  private async eligibleResponders(
    tx: DispatchTransaction,
    ids: readonly ResponderId[],
    requireAck: boolean,
  ): Promise<ResponderId[]> {
    const responders =
      ids.length > 1 && tx.responders.getMany
        ? await tx.responders.getMany(ids)
        : undefined;
    const eligible: ResponderId[] = [];
    for (const id of ids) {
      const responder = responders
        ? responders.get(id)
        : await tx.responders.get(id);
      if (!responder?.enabled) continue;
      if (requireAck && !hasCapability(responder.role, "incident:acknowledge"))
        continue;
      eligible.push(id);
    }
    return eligible;
  }
  private async routes(
    tx: DispatchTransaction,
    ids: readonly ResponderId[],
    requireAck: boolean,
    stepWorkId: string,
  ): Promise<{ responderId: ResponderId; contact: PagingContact }[]> {
    const routes: { responderId: ResponderId; contact: PagingContact }[] = [];
    if (!ids.length) return routes;
    const eligible = await this.eligibleResponders(tx, ids, requireAck);
    if (!eligible.length) return routes;
    const contactsByResponder =
      eligible.length > 1 && tx.routing.contactsFor
        ? await tx.routing.contactsFor(eligible)
        : undefined;
    for (const id of eligible) {
      const candidates = await validContacts(
        tx,
        id,
        stepWorkId,
        contactsByResponder ? (contactsByResponder.get(id) ?? []) : undefined,
      );
      const contact = candidates
        .filter((entry) => entry.enabled)
        .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))[0];
      if (contact) routes.push({ responderId: id, contact });
    }
    return routes;
  }
  private async recipients(
    tx: DispatchTransaction,
    page: OperationalPage,
    target: EscalationStep["target"],
    at: string,
  ): Promise<ResponderId[]> {
    if (target === "fallback") return page.policy.fallbackResponderIds;
    if (target === "operator") return page.policy.terminal.notifyResponderIds;
    if (target === "deployer") {
      if (!("deployment" in page.policy))
        throw new Error("Missing deployment routing context");
      const id = page.policy.deployment.mappedDeployerId;
      return id === null ? [] : [id];
    }
    if ("deployment" in page.policy)
      throw new Error("Unexpected scheduled deployment route");
    const id =
      target === "primary"
        ? page.policy.primaryScheduleId
        : page.policy.peerScheduleId;
    const schedule = await tx.routing.schedule(id);
    if (!schedule) return [];
    if (
      schedule.workspaceId !== tx.workspaceId ||
      schedule.serviceId !== page.policy.serviceId ||
      schedule.id !== id
    )
      throw new Error("Invalid schedule scope");
    const assignment = resolveSchedule(schedule, at);
    return assignment ? [assignment.responderId] : [];
  }
}
