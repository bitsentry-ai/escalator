import {
  createChannelSecretSchema,
  channelSecretOptionsSchema,
  configurationPageSchema,
} from "@bitsentry-escalator/features/contracts";
import { secretAdministrator } from "../../platform/trpc/secret-administrator.js";
import { t } from "../../platform/trpc/context.js";
/** Write-only credential values; only safe metadata leaves this transport. */
export const channelSecretsRouter = t.router({
  list: secretAdministrator
    .input(configurationPageSchema)
    .output(channelSecretOptionsSchema)
    .query(({ ctx, input }) =>
      ctx.secretWriter
        .list(ctx.actor, input, true)
        .then((page) =>
          channelSecretOptionsSchema.parse({ ...page, available: true }),
        ),
    ),
  create: secretAdministrator
    .input(createChannelSecretSchema)
    .mutation(async ({ ctx, input }) => {
      const bytes = Buffer.from(JSON.stringify(input.credentials), "utf8");
      try {
        const value = await ctx.secretWriter.create(
          ctx.actor,
          input.name,
          bytes,
          input.channel,
        );
        return { id: value.id, name: value.name, channel: input.channel };
      } finally {
        bytes.fill(0);
      }
    }),
});
