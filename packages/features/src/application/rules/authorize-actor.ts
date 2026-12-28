import {
  hasCapability,
  type Actor,
  type Capability,
} from "../../contracts/identity.js";
import type { FoundationTransaction } from "../ports/persistence.js";
import { RuleRequestError } from "./request-error.js";
/** The stored responder, not the actor's claim, decides whether the capability is held. */
export async function authorizeRuleActor(
  tx: Pick<FoundationTransaction, "workspaceId" | "responders">,
  actor: Actor,
  capability: Capability,
  message: string,
): Promise<void> {
  const responder = await tx.responders.get(actor.responderId);
  if (
    actor.workspaceId !== tx.workspaceId ||
    !responder?.enabled ||
    responder.workspaceId !== tx.workspaceId ||
    responder.id !== actor.responderId ||
    responder.role !== actor.role ||
    !hasCapability(responder.role, capability)
  )
    throw new RuleRequestError("FORBIDDEN", message);
}
