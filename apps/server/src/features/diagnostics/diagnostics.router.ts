import { authenticated } from "../../platform/trpc/authenticated.js";
import { t } from "../../platform/trpc/context.js";
export const diagnosticsRouter = t.router({
  report: authenticated.query(({ ctx }) => ctx.diagnostics.report(ctx.actor)),
  sharing: authenticated.query(({ ctx }) => ctx.sharing.status(ctx.actor)),
});
