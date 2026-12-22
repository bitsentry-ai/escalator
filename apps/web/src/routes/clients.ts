import type { CreateModelSecretInput } from "@bitsentry-escalator/features/contracts";
import type {
  DeploymentSettingsClient,
  DeploymentsClient,
  DiagnosticsClient,
  HeartbeatsClient,
  IncidentsClient,
  InvestigationReportsClient,
  InvestigationSettingsClient,
  LabelsClient,
  MetricsClient,
  OnCallClient,
  PagingSettingsClient,
  ProbesClient,
  RetentionClient,
  RulesClient,
  ServicesClient,
  SourcesClient,
} from "@bitsentry-escalator/features/ui";
import type { LocalAuthClient } from "../auth/auth-client.js";

function bind<T>(
  client: LocalAuthClient,
  queries: Record<string, string>,
  mutations: Record<string, string> = {},
): T {
  const out: Record<string, (input?: unknown) => Promise<unknown>> = {};
  for (const [k, p] of Object.entries(queries))
    out[k] = (input) => client.query(p, input);
  for (const [k, p] of Object.entries(mutations))
    out[k] = (input) => client.mutate(p, input);
  return out as unknown as T;
}

const SCOPE = { services: "services.list", environments: "incidents.environments" };
const DETECT_Q = { binding: "detection.getBinding", policies: "configuration.policies", ...SCOPE };
const DETECT_M = { configureBinding: "detection.configureBinding" };
const MON_Q = { ...DETECT_Q, secretOptions: "monitoringSecrets.list" };
const MON_M = { ...DETECT_M, createMonitoringSecret: "monitoringSecrets.create" };

export const servicesClient = (c: LocalAuthClient) =>
  bind<ServicesClient>(c, { listServices: "services.list", getService: "services.get" }, { createService: "services.create" });
export const diagnosticsClient = (c: LocalAuthClient) =>
  bind<DiagnosticsClient>(c, { report: "diagnostics.report", sharing: "diagnostics.sharing" });
export const incidentsClient = (c: LocalAuthClient) =>
  bind<IncidentsClient>(
    c,
    { list: "incidents.list", detail: "incidents.detail", deliveries: "incidents.deliveries", attempts: "incidents.attempts", policies: "incidents.policies", ...SCOPE },
    { create: "incidents.create", resolve: "incidents.resolve", createEnvironment: "incidents.createEnvironment" },
  );
export const oncallClient = (c: LocalAuthClient) =>
  bind<OnCallClient>(
    c,
    { schedules: "configuration.schedules", schedule: "configuration.schedule", coverage: "configuration.coverage", services: "services.list", responders: "configuration.responders" },
    { writeSchedule: "configuration.writeSchedule", preview: "configuration.preview" },
  );
export const settingsClient = (c: LocalAuthClient): PagingSettingsClient => ({
  ...oncallClient(c),
  ...bind<Omit<PagingSettingsClient, keyof OnCallClient>>(
    c,
    { storedPreview: "configuration.storedPreview", contacts: "configuration.contacts", policies: "configuration.policies", policy: "configuration.policy", availability: "configuration.availability", previews: "configuration.previews", secretOptions: "channelSecrets.list" },
    { writeContact: "configuration.writeContact", writePolicy: "configuration.writePolicy", writeAvailability: "configuration.writeAvailability", createSecret: "channelSecrets.create" },
  ),
});
export const probesClient = (c: LocalAuthClient) =>
  bind<ProbesClient>(c, { ...MON_Q, get: "probes.get", list: "probes.list", history: "probes.history" }, { ...MON_M, create: "probes.create", update: "probes.update", disable: "probes.disable" });
export const metricsClient = (c: LocalAuthClient) =>
  bind<MetricsClient>(c, { ...MON_Q, list: "metrics.list", get: "metrics.get", history: "metrics.history" }, { ...MON_M, create: "metrics.create", update: "metrics.update", disable: "metrics.disable" });
export const heartbeatsClient = (c: LocalAuthClient) =>
  bind<HeartbeatsClient>(c, { ...DETECT_Q, list: "heartbeats.list", get: "heartbeats.get", grants: "heartbeats.grants" }, { ...DETECT_M, create: "heartbeats.create", update: "heartbeats.update", disable: "heartbeats.disable", issueGrant: "heartbeats.issueGrant", revokeGrant: "heartbeats.revokeGrant" });
export const sourcesClient = (c: LocalAuthClient) =>
  bind<SourcesClient>(c, { ...MON_Q, list: "signals.list", get: "signals.get", grants: "signals.tokens" }, { ...MON_M, create: "signals.create", update: "signals.update", createProvider: "signals.createProvider", updateProvider: "signals.updateProvider", issueToken: "signals.issueToken", issueReceiver: "signals.issueReceiver", revoke: "signals.revokeToken" });
export const deploymentsClient = (c: LocalAuthClient) =>
  bind<DeploymentsClient>(c, { targets: "deployments.list", history: "deployments.history", detail: "deployments.detail", coverage: "deployments.coverage" });
export const deploymentSettingsClient = (c: LocalAuthClient) =>
  bind<DeploymentSettingsClient>(c, { ...SCOPE, policies: "incidents.policies", responders: "configuration.responders", grants: "deployments.grants" }, { create: "deployments.create", update: "deployments.update", issue: "deployments.issueGrant", revoke: "deployments.revokeGrant" });
export const investigationReportsClient = (c: LocalAuthClient): InvestigationReportsClient => ({
  read: (input) => c.query("investigationReports.get", input),
});
export const investigationSettingsClient = (c: LocalAuthClient, canManageSecrets = false): InvestigationSettingsClient => ({
  ...(canManageSecrets
    ? { createSecret: (input: CreateModelSecretInput) => c.mutate<{ id: string; name: string }>("investigationSettings.createSecret", input) }
    : {}),
  ...bind<Omit<InvestigationSettingsClient, "createSecret">>(
    c,
    { ...SCOPE, get: "investigationSettings.get", sources: "investigationSettings.sources" },
    { create: "investigationSettings.create", update: "investigationSettings.update" },
  ),
});
export const labelsClient = (c: LocalAuthClient) =>
  bind<LabelsClient>(c, { ...SCOPE, list: "labels.list", get: "labels.get", sources: "investigationSettings.sources" }, { create: "labels.create", edit: "labels.edit", review: "labels.review" });
const STREAM_LISTS = { signal: "signals.list", probe: "probes.list", metric: "metrics.list" } as const;
export const retentionClient = (c: LocalAuthClient): RetentionClient => ({
  get: () => c.query("retention.get"),
  update: (input) => c.mutate("retention.update", input),
  coverage: (input) => c.query("retention.coverage", input),
  streams: async (kind, input) => {
    const page = await c.query<Awaited<ReturnType<RetentionClient["streams"]>>>(STREAM_LISTS[kind], input);
    return { next: page.next, items: page.items.map(({ id, name }) => ({ id, name })) };
  },
});
export const rulesClient = (c: LocalAuthClient) =>
  bind<RulesClient>(
    c,
    { ...SCOPE, sources: "investigationSettings.sources", labels: "labels.list", modelSettings: "investigationSettings.get", reportDetail: "rules.reportDetail", access: "rules.access", list: "rules.list", get: "rules.get", history: "rules.history", export: "rules.export", replays: "rules.replays", replayResult: "rules.replayResult", proposals: "rules.proposals", proposal: "rules.proposal" },
    { create: "rules.create", edit: "rules.edit", adopt: "rules.adopt", import: "rules.import", review: "rules.review", activate: "rules.activate", retire: "rules.retire", replay: "rules.replay", propose: "rules.propose" },
  );
