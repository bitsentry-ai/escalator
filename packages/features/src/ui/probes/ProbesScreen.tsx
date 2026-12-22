import type { Probe } from "../../contracts/index.js";
import type { ProbesClient } from "../probes-client.js";
import { MonitoringListScreen } from "../shared/MonitoringListScreen.js";
import { DetectionBindingEditor } from "../detection/DetectionBindingEditor.js";
import { ProbeEditor } from "./ProbeEditor.js";
import { ProbeHistory } from "./ProbeHistory.js";
import { ProbeStatus } from "./ProbeStatus.js";

const LABELS = {
  heading: "probes.heading",
  guidance: "probes.guidance",
  loading: "probes.loading",
  error: "probes.error",
  refresh: "probes.refresh",
  create: "probes.create",
  empty: "probes.empty",
  moreItems: "probes.moreProbes",
};

export function ProbesScreen({
  client,
  canManage,
  t,
}: {
  client: ProbesClient;
  canManage: boolean;
  t: (key: string) => string;
}) {
  return (
    <MonitoringListScreen<Probe, ProbesClient>
      client={client}
      canManage={canManage}
      t={t}
      labels={LABELS}
      clearOnRefresh={false}
      renderMeta={(probe, services) => (
        <>
          {" · "}
          {probe.enabled ? t("probes.enabled") : t("probes.disabled")}
          {" · "}
          {services.find((service) => service.id === probe.serviceId)?.name ??
            probe.serviceId}
        </>
      )}
      renderDetail={({ selected, services, environments, onSaved }) => (
        <>
          {selected !== undefined && (
            <ProbeEditor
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
            <ProbeStatus
              key={`status:${selected.id}:${selected.version}`}
              client={client}
              id={selected.id}
              version={selected.version}
              t={t}
            />
          )}
          {selected && (
            <ProbeHistory
              key={selected.id}
              client={client}
              id={selected.id}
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
