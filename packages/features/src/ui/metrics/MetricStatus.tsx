import { MetricObservation } from "./MetricObservation.js";
import type { MetricsClient } from "../metrics-client.js";
import { styles } from "../incidents/styles.js";
import { useAsyncResource } from "../shared/useAsyncResource.js";

export function MetricStatus({
  client,
  id,
  version,
  t,
}: {
  client: MetricsClient;
  id: string;
  version: number;
  t: (key: string) => string;
}) {
  const { data: detail, loading, error, refresh } = useAsyncResource(
    () => client.get({ id }),
    [client, id, version],
  );
  const result = detail?.lastObservation;
  return (
    <section aria-label={t("monitoring.status")}>
      <h3>{t("monitoring.status")}</h3>
      <button style={styles.button} disabled={loading} onClick={refresh}>
        {t("probes.refresh")}
      </button>
      {loading && <p role="status">{t("probes.loading")}</p>}
      {error && <p role="alert">{t("probes.error")}</p>}
      {detail && (
        <>
          <p>
            {detail.metric.enabled ? t("probes.enabled") : t("probes.disabled")}{" "}
            · {t("probes.version")} {detail.metric.version}
          </p>
          <p>{t("monitoring.snapshotHelp")}</p>
          {result ? (
            <MetricObservation
              observation={result}
              currentVersion={detail.metric.version}
              t={t}
            />
          ) : (
            <p>{t("probes.noResults")}</p>
          )}
        </>
      )}
    </section>
  );
}
