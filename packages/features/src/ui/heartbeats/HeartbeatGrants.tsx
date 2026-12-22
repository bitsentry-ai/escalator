import { useCallback } from "react";
import {
  issueHeartbeatGrantSchema,
  type Heartbeat,
} from "../../contracts/index.js";
import type { HeartbeatsClient } from "../heartbeats-client.js";
import type { ProbePageInput } from "../probes-client.js";
import { TokenGrantPanel } from "../shared/TokenGrantPanel.js";

export function HeartbeatGrants({
  source,
  client,
  t,
}: {
  source: Heartbeat;
  client: HeartbeatsClient;
  t: (key: string) => string;
}) {
  const listGrants = useCallback(
    (page: ProbePageInput) => client.grants({ ...page, id: source.id }),
    [client, source.id],
  );
  return (
    <TokenGrantPanel
      scopeKey={[client, source.id]}
      helpKey="heartbeats.grantHelp"
      listGrants={listGrants}
      issueGrant={async (duration) => {
        if (!Number.isInteger(duration) || duration < 1 || duration > 90)
          throw new Error("Invalid validity");
        const input = issueHeartbeatGrantSchema.parse({
          id: source.id,
          expiresAt: new Date(Date.now() + duration * 86400000).toISOString(),
        });
        const result = await client.issueGrant(input);
        return { value: result.token, expiresAt: result.expiresAt };
      }}
      revokeGrant={(grantId) =>
        client.revokeGrant({ id: source.id, grantId })
      }
      t={t}
    />
  );
}
