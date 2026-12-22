import type {
  OperationalPage,
  RecipientDelivery,
} from "../../contracts/index.js";
import { escalationSteps } from "../../domain/escalation/ladder.js";
import type {
  DeliveryAttemptsCursor,
  PagingTransaction,
} from "./persistence.js";
import { pagingWorkId } from "./work-ids.js";

/** Only a person's acknowledgement or a resolve closes a page; nothing else may cancel its work. */
export const isClosed = (page: OperationalPage) =>
  page.state === "acknowledged" || page.state === "resolved";
async function cancelAttemptReceipts(
  tx: PagingTransaction,
  deliveries: readonly RecipientDelivery[],
): Promise<void> {
  let after: DeliveryAttemptsCursor | undefined;
  do {
    const batch = await tx.attempts.forDeliveries(
      deliveries.map((entry) => entry.id),
      { limit: 1000, after },
    );
    await tx.work.cancel(
      "job",
      batch.items.map((attempt) =>
        pagingWorkId(tx.workspaceId, "receipt", attempt.deliveryId, attempt.id),
      ),
    );
    after = batch.next ?? undefined;
  } while (after);
}

/** Only for a closed page, whose lock the caller holds. Provider requests never run in this transaction. */
export async function cancelDeliveryWork(
  tx: PagingTransaction,
  deliveries: readonly RecipientDelivery[],
): Promise<void> {
  if (
    deliveries.length > 100 ||
    deliveries.some((entry) => entry.workspaceId !== tx.workspaceId)
  )
    throw new Error("Invalid cancellation batch");
  await tx.work.cancel(
    "outbox",
    deliveries.map((entry) => pagingWorkId(tx.workspaceId, "send", entry.id)),
  );
  await cancelAttemptReceipts(tx, deliveries);
  for (const delivery of deliveries) {
    if (delivery.channel !== "pushover") continue;
    const id = pagingWorkId(tx.workspaceId, "cancel", delivery.id);
    await tx.work.enqueue("job", {
      id,
      kind: "paging.cancel",
      idempotencyKey: id,
      payload: {
        pageId: delivery.pageId,
        deliveryId: delivery.id,
        secretId: delivery.secretId,
        approvedSecretIds: [delivery.secretId],
      },
      dueAt: tx.now,
    });
  }
}
export async function cancelPageWork(
  tx: PagingTransaction,
  page: OperationalPage,
): Promise<void> {
  await tx.work.cancel(
    "job",
    escalationSteps(page.policy, page.createdAt).map((step) =>
      pagingWorkId(tx.workspaceId, "step", page.id, step.id),
    ),
  );
  let after: string | undefined;
  do {
    const batch = await tx.deliveries.forPage(page.id, { limit: 100, after });
    await cancelDeliveryWork(tx, batch.items);
    after = batch.next ?? undefined;
  } while (after);
}
