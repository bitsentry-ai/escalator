import { hasCapability, type Actor } from "../../contracts/index.js";
export class MonitorManagementError extends Error {
  constructor(
    readonly code:
      "forbidden" | "conflict" | "destination_denied" | "invalid_expiry",
  ) {
    super(code);
  }
}
export function authorizeMonitor(actor: Actor, write = false): void {
  if (!hasCapability(actor.role, write ? "service:manage" : "service:read"))
    throw new MonitorManagementError("forbidden");
}
