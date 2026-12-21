import { useState, type ReactNode } from "react";
import type { Environment, Service } from "../../contracts/index.js";
import { useIncidentCollection as useCollection } from "../incidents/useIncidentCollection.js";
import { styles } from "../incidents/styles.js";

type PageResult<T> = { items: T[]; next: string | null };

export interface MonitoringItem {
  id: string;
  name: string;
  enabled: boolean;
  serviceId: string;
  environmentId: string;
}

export interface MonitoringListClient<T extends MonitoringItem> {
  list(input?: { limit?: number; after?: string }): Promise<PageResult<T>>;
  services(input?: {
    limit?: number;
    after?: string;
  }): Promise<PageResult<Service>>;
  environments(input?: {
    limit?: number;
    after?: string;
  }): Promise<PageResult<Environment>>;
}

export interface MonitoringListLabels {
  heading: string;
  guidance: string;
  loading: string;
  error: string;
  refresh: string;
  create: string;
  empty: string;
  moreItems: string;
}

export function MonitoringListScreen<
  T extends MonitoringItem,
  C extends MonitoringListClient<T>,
>({
  client,
  canManage,
  t,
  labels,
  clearOnRefresh = true,
  renderMeta,
  renderDetail,
}: {
  client: C;
  canManage: boolean;
  t: (key: string) => string;
  labels: MonitoringListLabels;
  clearOnRefresh?: boolean;
  renderMeta: (
    item: T,
    services: readonly Service[],
    environments: readonly Environment[],
  ) => ReactNode;
  renderDetail: (args: {
    selected: T | null | undefined;
    services: Service[];
    environments: Environment[];
    onSaved: (item: T) => void;
  }) => ReactNode;
}) {
  const items = useCollection(client.list);
  const services = useCollection(client.services);
  const environments = useCollection(client.environments);
  const [selection, setSelection] = useState<{
    client: C;
    item: T | null;
  }>();
  const selected = selection?.client === client ? selection.item : undefined;
  const loading = items.loading || services.loading || environments.loading;

  return (
    <section aria-label={t(labels.heading)}>
      <h1>{t(labels.heading)}</h1>
      <p>{t(labels.guidance)}</p>
      {loading && <p role="status">{t(labels.loading)}</p>}
      {(items.error || services.error || environments.error) && (
        <p role="alert">{t(labels.error)}</p>
      )}
      <button
        style={styles.button}
        disabled={loading}
        onClick={() => {
          items.refresh();
          services.refresh();
          environments.refresh();
          if (clearOnRefresh) setSelection(undefined);
        }}
      >
        {t(labels.refresh)}
      </button>
      {canManage && (
        <button
          style={styles.button}
          disabled={loading || selected === null}
          onClick={() => setSelection({ client, item: null })}
        >
          {t(labels.create)}
        </button>
      )}
      {!items.loading && !items.error && !items.items.length && (
        <p>{t(labels.empty)}</p>
      )}
      <ul>
        {items.items.map((item) => (
          <li key={item.id}>
            <button
              style={styles.button}
              aria-pressed={selected?.id === item.id}
              onClick={() => setSelection({ client, item })}
            >
              {item.name}
            </button>
            {renderMeta(item, services.items, environments.items)}
          </li>
        ))}
      </ul>
      {items.next && (
        <button
          style={styles.button}
          disabled={items.loading}
          onClick={() => void items.more()}
        >
          {t(labels.moreItems)}
        </button>
      )}
      {services.next && (
        <button
          style={styles.button}
          disabled={services.loading}
          onClick={() => void services.more()}
        >
          {t("probes.moreServices")}
        </button>
      )}
      {environments.next && (
        <button
          style={styles.button}
          disabled={environments.loading}
          onClick={() => void environments.more()}
        >
          {t("probes.moreEnvironments")}
        </button>
      )}
      {renderDetail({
        selected,
        services: services.items,
        environments: environments.items,
        onSaved: (item) => {
          setSelection({ client, item });
          items.refresh();
        },
      })}
    </section>
  );
}
