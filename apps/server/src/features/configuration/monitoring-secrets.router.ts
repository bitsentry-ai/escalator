import {
  createMonitoringSecretSchema,
  monitoringSecretOptionsSchema,
  configurationPageSchema,
} from "@bitsentry-escalator/features/contracts";
import { encodeMonitoringSecret } from "@bitsentry-escalator/features/application";
import {
  secretAdministrator,
  storeCredential,
} from "../../platform/trpc/secret-administrator.js";
import { t } from "../../platform/trpc/context.js";
export const monitoringSecretsRouter = t.router({
  list: secretAdministrator
    .input(configurationPageSchema)
    .output(monitoringSecretOptionsSchema)
    .query(({ ctx, input }) =>
      ctx.secretWriter
        .list(ctx.actor, input)
        .then((page) => ({ ...page, available: true })),
    ),
  create: secretAdministrator
    .input(createMonitoringSecretSchema)
    .mutation(({ ctx, input }) =>
      storeCredential(
        ctx,
        input.name,
        encodeMonitoringSecret(input),
        "Unable to store monitoring credential",
      ),
    ),
});
