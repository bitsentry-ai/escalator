import type { MetricMonitor } from "../../contracts/index.js";
import type { MetricsClient } from "../metrics-client.js";
import { MonitoringListScreen } from "../shared/MonitoringListScreen.js";
import { DetectionBindingEditor } from "../detection/DetectionBindingEditor.js";
import { MetricEditor } from "./MetricEditor.js";
import { MetricHistory } from "./MetricHistory.js";
import { MetricStatus } from "./MetricStatus.js";

const LABELS = {
  heading: "metrics.heading",
  guidance: "metrics.guidance",
  loading: "sources.loading",
  error: "sources.error",
  refresh: "sources.refresh",
  create: "metrics.create",
  empty: "metrics.empty",
  moreItems: "metrics.more",
};

export function MetricsScreen({
  client,
  canManage,
  t,
}: {
  client: MetricsClient;
  canManage: boolean;
  t: (key: string) => string;
}) {
  return (
    <MonitoringListScreen<MetricMonitor, MetricsClient>
      client={client}
      canManage={canManage}
      t={t}
      labels={LABELS}
      renderMeta={(source, services, environments) => (
        <>
          {" · "}
          {source.enabled ? t("probes.enabled") : t("probes.disabled")}
          {" · "}
          {services.find((value) => value.id === source.serviceId)?.name ??
            source.serviceId}
          {" · "}
          {environments.find((value) => value.id === source.environmentId)
            ?.name ?? source.environmentId}
        </>
      )}
      renderDetail={({ selected, services, environments, onSaved }) => (
        <>
          {selected !== undefined && (
            <MetricEditor
              key={selected ? `${selected.id}:${selected.version}` : "new"}
              client={client}
              initial={selected ?? undefined}
              services={services}
              environments={environments}
              canManage={canManage}
              t={t}
              onSaved={onSaved}
            />
          )}
          {selected && (
            <MetricHistory
              key={selected.id}
              client={client}
              id={selected.id}
              version={selected.version}
              t={t}
            />
          )}
          {selected && (
            <MetricStatus
              key={`status:${selected.id}:${selected.version}`}
              client={client}
              id={selected.id}
              version={selected.version}
              t={t}
            />
          )}
          {selected && (
            <DetectionBindingEditor
              key={`${selected.serviceId}:${selected.environmentId}`}
              client={client}
              serviceId={selected.serviceId}
              environmentId={selected.environmentId}
              canManage={canManage}
              t={t}
            />
          )}
        </>
      )}
    />
  );
}
