import { useCallback } from "react";
import {
  issueSignalTokenSchema,
  usesProviderSignature,
  type SignalSource,
} from "../../contracts/index.js";
import type { SourcesClient } from "../sources-client.js";
import type { ProbePageInput } from "../probes-client.js";
import { TokenGrantPanel } from "../shared/TokenGrantPanel.js";

export function SourceGrants({
  source,
  client,
  t,
}: {
  source: SignalSource;
  client: SourcesClient;
  t: (key: string) => string;
}) {
  const listGrants = useCallback(
    (page: ProbePageInput) => client.grants({ ...page, sourceId: source.id }),
    [client, source.id],
  );
  return (
    <TokenGrantPanel
      scopeKey={[client, source.id]}
      helpKey="sources.grantHelp"
      issueDisabled={!source.enabled}
      listGrants={listGrants}
      issueGrant={async (days) => {
        const input = issueSignalTokenSchema.parse({
          sourceId: source.id,
          ttlSeconds: days * 86400,
        });
        if (source.intake && usesProviderSignature(source.intake)) {
          const result = await client.issueReceiver(input);
          return {
            value: result.receiverId,
            expiresAt: result.expiresAt,
            noticeKey: "sources.receiver",
            labelKey: "sources.receiver",
          };
        }
        const result = await client.issueToken(input);
        return { value: result.token, expiresAt: result.expiresAt };
      }}
      revokeGrant={(id) => client.revoke({ id })}
      t={t}
    />
  );
}
