import type { Heartbeat } from "../../contracts/index.js";
import type { HeartbeatsClient } from "../heartbeats-client.js";
import { MonitoringListScreen } from "../shared/MonitoringListScreen.js";
import { DetectionBindingEditor } from "../detection/DetectionBindingEditor.js";
import { HeartbeatEditor } from "./HeartbeatEditor.js";
import { HeartbeatGrants } from "./HeartbeatGrants.js";
import { HeartbeatStatus } from "./HeartbeatStatus.js";

const LABELS = {
  heading: "heartbeats.heading",
  guidance: "heartbeats.guidance",
  loading: "sources.loading",
  error: "sources.error",
  refresh: "sources.refresh",
  create: "heartbeats.create",
  empty: "heartbeats.empty",
  moreItems: "heartbeats.more",
};

export function HeartbeatsScreen({
  client,
  canManage,
  t,
}: {
  client: HeartbeatsClient;
  canManage: boolean;
  t: (key: string) => string;
}) {
  return (
    <MonitoringListScreen<Heartbeat, HeartbeatsClient>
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
            <HeartbeatEditor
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
          {canManage && selected && (
            <HeartbeatGrants
              key={`grants:${selected.id}:${selected.version}`}
              source={selected}
              client={client}
              t={t}
            />
          )}
          {selected && (
            <HeartbeatStatus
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
