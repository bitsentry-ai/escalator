import { TRPCError } from "@trpc/server";
import {
  hasCapability,
  type Actor,
} from "@bitsentry-escalator/features/contracts";
import { authenticated } from "./authenticated.js";
import type { AppContext } from "./context.js";
export const secretAdministrator = authenticated.use(({ ctx, next }) => {
  if (!hasCapability(ctx.actor.role, "secret:manage"))
    throw new TRPCError({ code: "FORBIDDEN" });
  return next({ ctx });
});
/** Stores write-only credential bytes, clears them, and returns only safe metadata. */
export async function storeCredential(
  ctx: Pick<AppContext, "secretWriter"> & { actor: Actor },
  name: string,
  bytes: Uint8Array,
  failureMessage: string,
) {
  try {
    const value = await ctx.secretWriter.create(ctx.actor, name, bytes);
    return { id: value.id, name: value.name };
  } catch {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: failureMessage,
    });
  } finally {
    bytes.fill(0);
  }
}
