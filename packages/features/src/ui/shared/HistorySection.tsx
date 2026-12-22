import type { ReactNode } from "react";
import type { ProbePageInput } from "../probes-client.js";
import { useIncidentCollection as useCollection } from "../incidents/useIncidentCollection.js";
import { styles } from "../incidents/styles.js";

export function HistorySection<T extends { id: string }>({
  load,
  helpKey,
  refreshKey,
  loadingKey,
  errorKey,
  renderItem,
  t,
}: {
  load: (page: ProbePageInput) => Promise<{ items: T[]; next: string | null }>;
  helpKey?: string;
  refreshKey: string;
  loadingKey: string;
  errorKey: string;
  renderItem: (item: T) => ReactNode;
  t: (key: string) => string;
}) {
  const results = useCollection(load);
  return (
    <section aria-label={t("probes.history")}>
      <h3>{t("probes.history")}</h3>
      {helpKey && <p>{t(helpKey)}</p>}
      <button
        style={styles.button}
        disabled={results.loading}
        onClick={results.refresh}
      >
        {t(refreshKey)}
      </button>
      {results.loading && <p role="status">{t(loadingKey)}</p>}
      {results.error && <p role="alert">{t(errorKey)}</p>}
      {!results.loading && !results.error && !results.items.length && (
        <p>{t("probes.noResults")}</p>
      )}
      <ul>
        {results.items.map((item) => (
          <li key={item.id}>{renderItem(item)}</li>
        ))}
      </ul>
      {results.next && (
        <button
          style={styles.button}
          disabled={results.loading}
          onClick={() => void results.more()}
        >
          {t("probes.moreResults")}
        </button>
      )}
    </section>
  );
}
