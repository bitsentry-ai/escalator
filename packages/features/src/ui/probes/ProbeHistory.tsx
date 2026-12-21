import { useCallback } from "react";
import type { ProbesClient, ProbePageInput } from "../probes-client.js";
import { HistorySection } from "../shared/HistorySection.js";

export function ProbeHistory({
  client,
  id,
  t,
}: {
  client: ProbesClient;
  id: string;
  t: (key: string) => string;
}) {
  const load = useCallback(
    (page: ProbePageInput) => client.history({ ...page, id }),
    [client, id],
  );
  return (
    <HistorySection
      load={load}
      refreshKey="probes.refresh"
      loadingKey="probes.loading"
      errorKey="probes.error"
      t={t}
      renderItem={(result) => (
        <>
          <time dateTime={result.observedAt}>{result.observedAt}</time>
          {" · "}
          {t(`probes.outcomes.${result.outcome}`)}
          {" · "}
          {t(`probes.reasons.${result.reason}`)}
          {" · "}
          {t("probes.version")} {result.probeVersion}
          {" · "}
          {result.durationMs} ms
          {result.statusCode !== null && <> · HTTP {result.statusCode}</>}
        </>
      )}
    />
  );
}
