import type { HeartbeatsClient } from "../heartbeats-client.js";
import { styles } from "../incidents/styles.js";
import { useAsyncResource } from "../shared/useAsyncResource.js";

export function HeartbeatStatus({
  client,
  id,
  version,
  t,
}: {
  client: HeartbeatsClient;
  id: string;
  version: number;
  t: (key: string) => string;
}) {
  const { data: state, loading, error, refresh } = useAsyncResource(
    async () => (await client.get({ id })).state,
    [client, id, version],
  );
  return (
    <section aria-label={t("heartbeats.status")}>
      <h3>{t("heartbeats.status")}</h3>
      <p>{t("monitoring.snapshotHelp")}</p>
      <button style={styles.button} disabled={loading} onClick={refresh}>
        {t("sources.refresh")}
      </button>
      {loading && <p role="status">{t("sources.loading")}</p>}
      {error && <p role="alert">{t("sources.error")}</p>}
      {!loading && !error && (
        <dl>
          {(["lastAcceptedAt", "deadlineAt", "missedAt"] as const).map(
            (field) => (
              <div key={field}>
                <dt>{t("heartbeats." + field)}</dt>
                <dd>
                  {state?.[field] ? (
                    <time dateTime={state[field]}>{state[field]}</time>
                  ) : (
                    t("heartbeats.none")
                  )}
                </dd>
              </div>
            ),
          )}
        </dl>
      )}
      <p>{t("heartbeats.statusHelp")}</p>
    </section>
  );
}
