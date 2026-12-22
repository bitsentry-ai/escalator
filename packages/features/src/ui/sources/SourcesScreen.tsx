import type { SignalSource } from "../../contracts/index.js";
import type { SourcesClient } from "../sources-client.js";
import { MonitoringListScreen } from "../shared/MonitoringListScreen.js";
import { DetectionBindingEditor } from "../detection/DetectionBindingEditor.js";
import { SourceEditor } from "./SourceEditor.js";
import { SourceGrants } from "./SourceGrants.js";

const LABELS = {
  heading: "sources.heading",
  guidance: "sources.guidance",
  loading: "sources.loading",
  error: "sources.error",
  refresh: "sources.refresh",
  create: "sources.create",
  empty: "sources.empty",
  moreItems: "sources.more",
};

export function SourcesScreen({
  client,
  canManage,
  t,
}: {
  client: SourcesClient;
  canManage: boolean;
  t: (key: string) => string;
}) {
  return (
    <MonitoringListScreen<SignalSource, SourcesClient>
      client={client}
      canManage={canManage}
      t={t}
      labels={LABELS}
      renderMeta={(source, services, environments) => (
        <>
          {" · "}
          {source.kind}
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
      renderDetail={({ selected, services, environments, onSaved }) => {
        const managed =
          selected && ["probe", "heartbeat", "metrics"].includes(selected.kind);
        return (
          <>
            {selected !== undefined && (
              <SourceEditor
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
            {canManage && selected && !managed && (
              <SourceGrants
                key={`grants:${selected.id}:${selected.version}`}
                source={selected}
                client={client}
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
        );
      }}
    />
  );
}
