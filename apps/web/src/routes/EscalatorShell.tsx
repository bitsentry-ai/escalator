import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasCapability } from "@bitsentry-escalator/features/contracts";
import {
  DeploymentsScreen,
  DiagnosticsScreen,
  HeartbeatsScreen,
  IncidentsScreen,
  InvestigationSettingsScreen,
  LabelsScreen,
  MetricsScreen,
  OnCallScreen,
  ProbesScreen,
  RetentionScreen,
  RulesScreen,
  ServicesScreen,
  SettingsScreen,
  SourcesScreen,
} from "@bitsentry-escalator/features/ui";
import type { LocalAuthClient, LocalUser } from "../auth/auth-client.js";
import * as clients from "./clients.js";

type ShellView =
  | "services"
  | "incidents"
  | "oncall"
  | "contacts"
  | "probes"
  | "sources"
  | "heartbeats"
  | "metrics"
  | "retention"
  | "deployments"
  | "investigation"
  | "labels"
  | "rules"
  | "diagnostics";

const NAV_ITEMS: readonly [ShellView, string][] = [
  ["services", "services.title"],
  ["incidents", "incidents.heading"],
  ["oncall", "oncall.heading"],
  ["contacts", "settings.heading"],
  ["probes", "probes.heading"],
  ["sources", "sources.heading"],
  ["heartbeats", "heartbeats.heading"],
  ["metrics", "metrics.heading"],
  ["deployments", "deployments.heading"],
  ["retention", "retention.heading"],
  ["investigation", "investigationSettings.heading"],
  ["labels", "labels.heading"],
  ["rules", "rules.heading"],
];

function ShellRoute({
  view,
  client,
  user,
}: {
  view: ShellView;
  client: LocalAuthClient;
  user: LocalUser;
}) {
  const { t } = useTranslation("escalator");
  const translate = (key: string) => t(key);
  const canService = hasCapability(user.role, "service:manage");
  const canSchedule = hasCapability(user.role, "schedule:manage");
  const canResolve = hasCapability(user.role, "incident:resolve");
  const canSecret = hasCapability(user.role, "secret:manage");
  const c = useMemo(
    () => ({
      services: clients.servicesClient(client),
      incidents: clients.incidentsClient(client),
      oncall: clients.oncallClient(client),
      settings: clients.settingsClient(client),
      probes: clients.probesClient(client),
      sources: clients.sourcesClient(client),
      heartbeats: clients.heartbeatsClient(client),
      metrics: clients.metricsClient(client),
      retention: clients.retentionClient(client),
      deployments: clients.deploymentsClient(client),
      deploymentSettings: clients.deploymentSettingsClient(client),
      reports: clients.investigationReportsClient(client),
      labels: clients.labelsClient(client),
      rules: clients.rulesClient(client),
      diagnostics: clients.diagnosticsClient(client),
    }),
    [client],
  );
  const invSettings = useMemo(
    () => clients.investigationSettingsClient(client, canSecret),
    [client, canSecret],
  );
  const routes: Record<ShellView, () => React.JSX.Element> = {
    services: () => <ServicesScreen key={user.id} client={c.services} canCreate={canService} t={translate} />,
    incidents: () => (
      <IncidentsScreen
        key={user.id}
        client={c.incidents}
        reports={c.reports}
        labels={c.labels}
        rules={c.rules}
        canCreate={hasCapability(user.role, "incident:create")}
        canResolve={canResolve}
        canManageEnvironment={canService}
        t={translate}
      />
    ),
    oncall: () => <OnCallScreen key={user.id} client={c.oncall} canManage={canSchedule} t={translate} />,
    contacts: () => <SettingsScreen key={user.id} client={c.settings} canManage={canSchedule} t={translate} />,
    probes: () => <ProbesScreen key={user.id} client={c.probes} canManage={canService} t={translate} />,
    sources: () => <SourcesScreen key={user.id} client={c.sources} canManage={canService} t={translate} />,
    heartbeats: () => <HeartbeatsScreen key={user.id} client={c.heartbeats} canManage={canService} t={translate} />,
    metrics: () => <MetricsScreen key={user.id} client={c.metrics} canManage={canService} t={translate} />,
    retention: () => <RetentionScreen key={user.id} client={c.retention} canManage={canService} t={translate} />,
    deployments: () => (
      <DeploymentsScreen
        key={user.id}
        client={c.deployments}
        settings={c.deploymentSettings}
        canManage={canService}
        pagingAvailable={true}
        incidents={c.incidents}
        canResolve={canResolve}
        t={translate}
      />
    ),
    investigation: () => <InvestigationSettingsScreen key={user.id} client={invSettings} canManage={canService} t={translate} />,
    labels: () => <LabelsScreen key={user.id} client={c.labels} canLabel={canResolve} t={translate} />,
    rules: () => <RulesScreen key={`${user.id}:${user.role}`} client={c.rules} t={translate} />,
    diagnostics: () => <DiagnosticsScreen key={user.id} client={c.diagnostics} t={translate} />,
  };
  return routes[view]();
}

export function EscalatorShell({
  client,
  user,
}: {
  client: LocalAuthClient;
  user: LocalUser;
}) {
  const { t } = useTranslation("escalator");
  const [view, setView] = useState<ShellView>("services");
  return (
    <>
      <nav aria-label={t("title")}>
        {NAV_ITEMS.map(([key, label]) => (
          <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>
            {t(label)}
          </button>
        ))}
        {hasCapability(user.role, "audit:read") && (
          <button aria-pressed={view === "diagnostics"} onClick={() => setView("diagnostics")}>
            {t("diagnostics.heading")}
          </button>
        )}
      </nav>
      <ShellRoute view={view} client={client} user={user} />
    </>
  );
}
