import { useCallback } from "react";
import type { MetricsClient } from "../metrics-client.js";
import type { ProbePageInput } from "../probes-client.js";
import { HistorySection } from "../shared/HistorySection.js";
import { MetricObservation } from "./MetricObservation.js";

export function MetricHistory({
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
  const load = useCallback(
    (page: ProbePageInput) => client.history({ ...page, id }),
    [client, id],
  );
  return (
    <HistorySection
      load={load}
      helpKey="metrics.historyHelp"
      refreshKey="sources.refresh"
      loadingKey="sources.loading"
      errorKey="sources.error"
      t={t}
      renderItem={(observation) => (
        <MetricObservation
          observation={observation}
          currentVersion={version}
          t={t}
        />
      )}
    />
  );
}
