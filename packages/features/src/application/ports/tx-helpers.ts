import { opaqueIdSchema } from "../../contracts/identity.js";
import { PersistenceError, type PageRequest } from "./persistence.js";

export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new PersistenceError("not_found");
  return value;
}

export function assertOpaquePage(input: PageRequest): void {
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 100 ||
    (input.after !== undefined &&
      !opaqueIdSchema.safeParse(input.after).success)
  )
    throw new PersistenceError("invalid_page");
}

export function assertStringPage(input: PageRequest): void {
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 100 ||
    (input.after !== undefined &&
      (typeof input.after !== "string" || input.after.length > 200))
  )
    throw new PersistenceError("invalid_page");
}

export function assertScoped(
  workspaceId: string,
  value: { workspaceId: string },
): void {
  if (value.workspaceId !== workspaceId)
    throw new PersistenceError("scope_violation");
}
