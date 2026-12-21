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

function bindClient(
  client: LocalAuthClient,
  queries: Record<string, string>,
  mutations: Record<string, string> = {},
): Record<string, (input?: unknown) => Promise<unknown>> {
  const bound: Record<string, (input?: unknown) => Promise<unknown>> = {};
  for (const [key, proc] of Object.entries(queries))
    bound[key] = (input) => client.query(proc, input);
  for (const [key, proc] of Object.entries(mutations))
    bound[key] = (input) => client.mutate(proc, input);
  return bound;
}

const DETECTION_QUERIES = {
  binding: "detection.getBinding",
  policies: "configuration.policies",
};
const DETECTION_MUTATIONS = {
  configureBinding: "detection.configureBinding",
};
const MONITOR_SCOPE_QUERIES = {
  ...DETECTION_QUERIES,
  services: "services.list",
  environments: "incidents.environments",
};
const MONITORING_SECRET_QUERIES = {
  ...MONITOR_SCOPE_QUERIES,
  secretOptions: "monitoringSecrets.list",
};
const MONITORING_SECRET_MUTATIONS = {
  ...DETECTION_MUTATIONS,
  createMonitoringSecret: "monitoringSecrets.create",
};

export const servicesClient = (client: LocalAuthClient): ServicesClient =>
  bindClient(
    client,
    { listServices: "services.list", getService: "services.get" },
    { createService: "services.create" },
  ) as unknown as ServicesClient;

export const diagnosticsClient = (client: LocalAuthClient): DiagnosticsClient =>
  bindClient(client, {
    report: "diagnostics.report",
    sharing: "diagnostics.sharing",
  }) as unknown as DiagnosticsClient;

export const incidentsClient = (client: LocalAuthClient): IncidentsClient =>
  bindClient(
    client,
    {
      list: "incidents.list",
      detail: "incidents.detail",
      deliveries: "incidents.deliveries",
      attempts: "incidents.attempts",
      services: "services.list",
      environments: "incidents.environments",
      policies: "incidents.policies",
    },
    {
      create: "incidents.create",
      resolve: "incidents.resolve",
      createEnvironment: "incidents.createEnvironment",
    },
  ) as unknown as IncidentsClient;

export const oncallClient = (client: LocalAuthClient): OnCallClient =>
  bindClient(
    client,
    {
      schedules: "configuration.schedules",
      schedule: "configuration.schedule",
      coverage: "configuration.coverage",
      services: "services.list",
      responders: "configuration.responders",
    },
    {
      writeSchedule: "configuration.writeSchedule",
      preview: "configuration.preview",
    },
  ) as unknown as OnCallClient;

export const settingsClient = (client: LocalAuthClient): PagingSettingsClient =>
  ({
    ...oncallClient(client),
    ...bindClient(
      client,
      {
        storedPreview: "configuration.storedPreview",
        contacts: "configuration.contacts",
        policies: "configuration.policies",
        policy: "configuration.policy",
        availability: "configuration.availability",
        previews: "configuration.previews",
        secretOptions: "channelSecrets.list",
      },
      {
        writeContact: "configuration.writeContact",
        writePolicy: "configuration.writePolicy",
        writeAvailability: "configuration.writeAvailability",
        createSecret: "channelSecrets.create",
      },
    ),
  }) as unknown as PagingSettingsClient;

export const probesClient = (client: LocalAuthClient): ProbesClient =>
  bindClient(
    client,
    {
      ...MONITORING_SECRET_QUERIES,
      get: "probes.get",
      list: "probes.list",
      history: "probes.history",
    },
    {
      ...MONITORING_SECRET_MUTATIONS,
      create: "probes.create",
      update: "probes.update",
      disable: "probes.disable",
    },
  ) as unknown as ProbesClient;

export const metricsClient = (client: LocalAuthClient): MetricsClient =>
  bindClient(
    client,
    {
      ...MONITORING_SECRET_QUERIES,
      list: "metrics.list",
      get: "metrics.get",
      history: "metrics.history",
    },
    {
      ...MONITORING_SECRET_MUTATIONS,
      create: "metrics.create",
      update: "metrics.update",
      disable: "metrics.disable",
    },
  ) as unknown as MetricsClient;

export const heartbeatsClient = (client: LocalAuthClient): HeartbeatsClient =>
  bindClient(
    client,
    {
      ...MONITOR_SCOPE_QUERIES,
      list: "heartbeats.list",
      get: "heartbeats.get",
      grants: "heartbeats.grants",
    },
    {
      ...DETECTION_MUTATIONS,
      create: "heartbeats.create",
      update: "heartbeats.update",
      disable: "heartbeats.disable",
      issueGrant: "heartbeats.issueGrant",
      revokeGrant: "heartbeats.revokeGrant",
    },
  ) as unknown as HeartbeatsClient;

export const sourcesClient = (client: LocalAuthClient): SourcesClient =>
  bindClient(
    client,
    {
      ...MONITORING_SECRET_QUERIES,
      list: "signals.list",
      grants: "signals.tokens",
    },
    {
      ...MONITORING_SECRET_MUTATIONS,
      create: "signals.create",
      update: "signals.update",
      createProvider: "signals.createProvider",
      updateProvider: "signals.updateProvider",
      issueToken: "signals.issueToken",
      issueReceiver: "signals.issueReceiver",
      revoke: "signals.revokeToken",
    },
  ) as unknown as SourcesClient;

export const deploymentsClient = (client: LocalAuthClient): DeploymentsClient =>
  bindClient(client, {
    targets: "deployments.list",
    history: "deployments.history",
    detail: "deployments.detail",
    coverage: "deployments.coverage",
  }) as unknown as DeploymentsClient;

export const deploymentSettingsClient = (
  client: LocalAuthClient,
): DeploymentSettingsClient =>
  bindClient(
    client,
    {
      services: "services.list",
      environments: "incidents.environments",
      policies: "incidents.policies",
      responders: "configuration.responders",
      grants: "deployments.grants",
    },
    {
      create: "deployments.create",
      update: "deployments.update",
      issue: "deployments.issueGrant",
      revoke: "deployments.revokeGrant",
    },
  ) as unknown as DeploymentSettingsClient;

export const investigationReportsClient = (
  client: LocalAuthClient,
): InvestigationReportsClient => ({
  read: (input) => client.query("investigationReports.get", input),
});

export const investigationSettingsClient = (
  client: LocalAuthClient,
  canManageSecrets = false,
): InvestigationSettingsClient =>
  ({
    ...(canManageSecrets
      ? {
          createSecret: (input: CreateModelSecretInput) =>
            client.mutate<{ id: string; name: string }>(
              "investigationSettings.createSecret",
              input,
            ),
        }
      : {}),
    ...bindClient(
      client,
      {
        services: "services.list",
        environments: "incidents.environments",
        get: "investigationSettings.get",
        sources: "investigationSettings.sources",
      },
      {
        create: "investigationSettings.create",
        update: "investigationSettings.update",
      },
    ),
  }) as unknown as InvestigationSettingsClient;

export const labelsClient = (client: LocalAuthClient): LabelsClient =>
  bindClient(
    client,
    {
      services: "services.list",
      environments: "incidents.environments",
      list: "labels.list",
      get: "labels.get",
      sources: "investigationSettings.sources",
    },
    {
      create: "labels.create",
      edit: "labels.edit",
      review: "labels.review",
    },
  ) as unknown as LabelsClient;

const STREAM_LISTS = {
  signal: "signals.list",
  probe: "probes.list",
  metric: "metrics.list",
} as const;

export const retentionClient = (client: LocalAuthClient): RetentionClient => ({
  get: () => client.query("retention.get"),
  update: (input) => client.mutate("retention.update", input),
  coverage: (input) => client.query("retention.coverage", input),
  streams: async (kind, input) => {
    const page = await client.query<
      Awaited<ReturnType<RetentionClient["streams"]>>
    >(STREAM_LISTS[kind], input);
    return {
      next: page.next,
      items: page.items.map(({ id, name }) => ({ id, name })),
    };
  },
});

export const rulesClient = (client: LocalAuthClient): RulesClient =>
  bindClient(
    client,
    {
      services: "services.list",
      environments: "incidents.environments",
      sources: "investigationSettings.sources",
      labels: "labels.list",
      modelSettings: "investigationSettings.get",
      reportDetail: "rules.reportDetail",
      access: "rules.access",
      list: "rules.list",
      get: "rules.get",
      history: "rules.history",
      export: "rules.export",
      replays: "rules.replays",
      replayResult: "rules.replayResult",
      proposals: "rules.proposals",
      proposal: "rules.proposal",
    },
    {
      create: "rules.create",
      edit: "rules.edit",
      adopt: "rules.adopt",
      import: "rules.import",
      review: "rules.review",
      activate: "rules.activate",
      retire: "rules.retire",
      replay: "rules.replay",
      propose: "rules.propose",
    },
  ) as unknown as RulesClient;
