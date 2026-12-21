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
import {
  deploymentSettingsClient,
  deploymentsClient,
  diagnosticsClient,
  heartbeatsClient,
  incidentsClient,
  investigationReportsClient,
  investigationSettingsClient,
  labelsClient,
  metricsClient,
  oncallClient,
  probesClient,
  retentionClient,
  rulesClient,
  servicesClient,
  settingsClient,
  sourcesClient,
} from "./clients.js";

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

const NAV_ITEMS: readonly { view: ShellView; label: string }[] = [
  { view: "services", label: "services.title" },
  { view: "incidents", label: "incidents.heading" },
  { view: "oncall", label: "oncall.heading" },
  { view: "contacts", label: "settings.heading" },
  { view: "probes", label: "probes.heading" },
  { view: "sources", label: "sources.heading" },
  { view: "heartbeats", label: "heartbeats.heading" },
  { view: "metrics", label: "metrics.heading" },
  { view: "deployments", label: "deployments.heading" },
  { view: "retention", label: "retention.heading" },
  { view: "investigation", label: "investigationSettings.heading" },
  { view: "labels", label: "labels.heading" },
  { view: "rules", label: "rules.heading" },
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
  const canManageService = hasCapability(user.role, "service:manage");
  const canManageSchedule = hasCapability(user.role, "schedule:manage");
  const canResolve = hasCapability(user.role, "incident:resolve");
  const canManageSecrets = hasCapability(user.role, "secret:manage");
  const c = useMemo(
    () => ({
      services: servicesClient(client),
      incidents: incidentsClient(client),
      oncall: oncallClient(client),
      settings: settingsClient(client),
      probes: probesClient(client),
      sources: sourcesClient(client),
      heartbeats: heartbeatsClient(client),
      metrics: metricsClient(client),
      retention: retentionClient(client),
      deployments: deploymentsClient(client),
      deploymentSettings: deploymentSettingsClient(client),
      investigationReports: investigationReportsClient(client),
      labels: labelsClient(client),
      rules: rulesClient(client),
      diagnostics: diagnosticsClient(client),
    }),
    [client],
  );
  const investigationSettings = useMemo(
    () => investigationSettingsClient(client, canManageSecrets),
    [client, canManageSecrets],
  );

  const routes: Record<ShellView, () => React.JSX.Element> = {
    services: () => (
      <ServicesScreen
        key={user.id}
        client={c.services}
        canCreate={canManageService}
        t={translate}
      />
    ),
    incidents: () => (
      <IncidentsScreen
        key={user.id}
        client={c.incidents}
        reports={c.investigationReports}
        labels={c.labels}
        rules={c.rules}
        canCreate={hasCapability(user.role, "incident:create")}
        canResolve={canResolve}
        canManageEnvironment={canManageService}
        t={translate}
      />
    ),
    oncall: () => (
      <OnCallScreen
        key={user.id}
        client={c.oncall}
        canManage={canManageSchedule}
        t={translate}
      />
    ),
    contacts: () => (
      <SettingsScreen
        key={user.id}
        client={c.settings}
        canManage={canManageSchedule}
        t={translate}
      />
    ),
    probes: () => (
      <ProbesScreen
        key={user.id}
        client={c.probes}
        canManage={canManageService}
        t={translate}
      />
    ),
    sources: () => (
      <SourcesScreen
        key={user.id}
        client={c.sources}
        canManage={canManageService}
        t={translate}
      />
    ),
    heartbeats: () => (
      <HeartbeatsScreen
        key={user.id}
        client={c.heartbeats}
        canManage={canManageService}
        t={translate}
      />
    ),
    metrics: () => (
      <MetricsScreen
        key={user.id}
        client={c.metrics}
        canManage={canManageService}
        t={translate}
      />
    ),
    retention: () => (
      <RetentionScreen
        key={user.id}
        client={c.retention}
        canManage={canManageService}
        t={translate}
      />
    ),
    deployments: () => (
      <DeploymentsScreen
        key={user.id}
        client={c.deployments}
        settings={c.deploymentSettings}
        canManage={canManageService}
        pagingAvailable={true}
        incidents={c.incidents}
        canResolve={canResolve}
        t={translate}
      />
    ),
    investigation: () => (
      <InvestigationSettingsScreen
        key={user.id}
        client={investigationSettings}
        canManage={canManageService}
        t={translate}
      />
    ),
    labels: () => (
      <LabelsScreen
        key={user.id}
        client={c.labels}
        canLabel={canResolve}
        t={translate}
      />
    ),
    rules: () => (
      <RulesScreen
        key={`${user.id}:${user.role}`}
        client={c.rules}
        t={translate}
      />
    ),
    diagnostics: () => (
      <DiagnosticsScreen key={user.id} client={c.diagnostics} t={translate} />
    ),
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
        {NAV_ITEMS.map((item) => (
          <button
            key={item.view}
            aria-pressed={view === item.view}
            onClick={() => setView(item.view)}
          >
            {t(item.label)}
          </button>
        ))}
        {hasCapability(user.role, "audit:read") && (
          <button
            aria-pressed={view === "diagnostics"}
            onClick={() => setView("diagnostics")}
          >
            {t("diagnostics.heading")}
          </button>
        )}
      </nav>
      <ShellRoute view={view} client={client} user={user} />
    </>
  );
}
