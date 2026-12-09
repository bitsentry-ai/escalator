import { useCallback, useEffect, useRef, useState } from "react";
import {
  setupMilestones,
  type DiagnosticsReport,
  type DiagnosticsSharing,
  type PagingChannel,
  type WorkKind,
} from "../../contracts/index.js";
import { channelLabel } from "../settings/channel-label.js";
import type { DiagnosticsClient } from "./diagnostics-client.js";
import { attentionSummary, nextSetupStep } from "./summary.js";
type Text = (key: string) => string;
type Row = [label: string, value: number | string];
type Report = DiagnosticsReport;
const cell = { textAlign: "left", padding: "4px 8px" } as const;
function Counts({ caption, rows }: { caption: string; rows: Row[] }) {
  if (!rows.length) return null;
  return (
    <table style={{ borderCollapse: "collapse", marginBottom: 12, minWidth: "min(100%, 24rem)" }}>
      <caption style={{ textAlign: "left", fontWeight: 600 }}>
        {caption}
      </caption>
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label}>
            <th scope="row" style={cell}>
              {label}
            </th>
            <td style={cell}>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
const nonZero = (rows: Row[]) => rows.filter(([, value]) => value !== 0);
function Unavailable({ heading, t }: { heading: string; t: Text }) {
  return (
    <>
      <h3>{heading}</h3>
      <p>{t("diagnostics.unavailable")}</p>
    </>
  );
}
const milestoneLabels = (
  t: Text,
): Record<(typeof setupMilestones)[number], string> => ({
  service: t("diagnostics.milestones.service"),
  environment: t("diagnostics.milestones.environment"),
  channelCredential: t("diagnostics.milestones.channelCredential"),
  contact: t("diagnostics.milestones.contact"),
  schedule: t("diagnostics.milestones.schedule"),
  enabledPolicy: t("diagnostics.milestones.enabledPolicy"),
  signalSourceOrMonitor: t("diagnostics.milestones.signalSourceOrMonitor"),
  firstIncident: t("diagnostics.milestones.firstIncident"),
  firstPageAccepted: t("diagnostics.milestones.firstPageAccepted"),
  firstAcknowledgement: t("diagnostics.milestones.firstAcknowledgement"),
});
function workLabel(kind: WorkKind, t: Text): string {
  const groups: Record<string, string> = {
    paging: t("diagnostics.work.paging"),
    signal: t("diagnostics.work.signal"),
    probe: t("probes.heading"),
    heartbeat: t("heartbeats.heading"),
    metrics: t("metrics.heading"),
    deployment: t("deployments.heading"),
    retention: t("retention.heading"),
    rules: t("rules.heading"),
    investigation: t("investigationReport.heading"),
    health: t("diagnostics.work.watchdog"),
  };
  const group = groups[kind.split(".")[0]];
  return group ? `${group} (${kind})` : t("diagnostics.work.other");
}
const entries = <K extends string, V>(counts: Partial<Record<K, V>>) =>
  Object.entries(counts) as [K, V][];
function SetupSection({ setup, t }: { setup: Report["setup"]; t: Text }) {
  if (!setup) return <p>{t("diagnostics.unavailable")}</p>;
  const labels = milestoneLabels(t);
  const next = nextSetupStep(setup);
  return (
    <>
      <p>
        {next
          ? `${t("diagnostics.nextStep")}: ${labels[next]}`
          : t("diagnostics.setupDone")}
      </p>
      <ol>
        {setupMilestones.map((milestone) => (
          <li key={milestone}>
            {labels[milestone]}:{" "}
            {setup[milestone]
              ? t("diagnostics.done")
              : t("diagnostics.notDone")}
          </li>
        ))}
      </ol>
    </>
  );
}
function ChannelTable({
  caption,
  byChannel,
  columns,
  t,
}: {
  caption: string;
  byChannel: Partial<Record<PagingChannel, Record<string, number>>>;
  columns: Record<string, string>;
  t: Text;
}) {
  return (
    <Counts
      caption={caption}
      rows={nonZero(
        entries(byChannel).flatMap(([channel, counts]) =>
          entries(counts).map(
            ([key, value]): Row => [
              `${channelLabel(channel, t)}: ${columns[key] ?? key}`,
              value,
            ],
          ),
        ),
      )}
    />
  );
}
function UsageSection({ report, t }: { report: Report; t: Text }) {
  const { configuration: c, activity: a } = report;
  const yesNo = (value: boolean) =>
    value ? t("diagnostics.yes") : t("diagnostics.no");
  const recency = {
    none: t("diagnostics.recency.none"),
    day: t("diagnostics.recency.day"),
    week: t("diagnostics.recency.week"),
    month: t("diagnostics.recency.month"),
    older: t("diagnostics.recency.older"),
  };
  return (
    <>
      {c ? (
        <>
          <Counts
            caption={t("diagnostics.configuration")}
            rows={[
              [t("services.title"), c.services],
              [t("diagnostics.environments"), c.environments],
              [t("diagnostics.schedules"), c.schedules],
              [t("diagnostics.enabledPolicies"), c.enabledPolicies],
              [t("probes.heading"), c.probes],
              [t("heartbeats.heading"), c.heartbeats],
              [t("metrics.heading"), c.metricMonitors],
              [t("diagnostics.deployTargets"), c.deployTargets],
              [
                t("diagnostics.investigationConfigured"),
                yesNo(c.investigationConfigured),
              ],
              [t("auth.administrator"), c.responders.administrator],
              [t("auth.responder"), c.responders.responder],
              [t("auth.viewer"), c.responders.viewer],
            ]}
          />
          <Counts
            caption={t("diagnostics.contacts")}
            rows={entries(c.contactsByChannel).map(([channel, value]) => [
              channelLabel(channel, t),
              value,
            ])}
          />
          <Counts
            caption={t("diagnostics.sources")}
            rows={[
              [t("sources.generic"), c.signalSourcesByKind.generic],
              ["Sentry", c.signalSourcesByKind.sentry],
              ["GlitchTip", c.signalSourcesByKind.glitchtip],
              ["Grafana", c.signalSourcesByKind.grafana],
              [t("probes.heading"), c.signalSourcesByKind.probe],
              [t("heartbeats.heading"), c.signalSourcesByKind.heartbeat],
              [t("metrics.heading"), c.signalSourcesByKind.metrics],
            ]}
          />
        </>
      ) : (
        <Unavailable heading={t("diagnostics.configuration")} t={t} />
      )}
      {a ? (
        <>
          <Counts
            caption={t("diagnostics.activity")}
            rows={[
              [t("diagnostics.incidentsOpened"), a.incidentsOpened],
              [t("diagnostics.lastIncident"), recency[a.lastIncident]],
              [
                t("diagnostics.lastAcknowledgement"),
                recency[a.lastAcknowledgement],
              ],
            ]}
          />
          <Counts
            caption={t("diagnostics.pagesByState")}
            rows={[
              [t("incidents.states.open"), a.pagesByState.open],
              [t("incidents.states.acknowledged"), a.pagesByState.acknowledged],
              [t("incidents.states.resolved"), a.pagesByState.resolved],
              [t("incidents.states.exhausted"), a.pagesByState.exhausted],
            ]}
          />
          <Counts
            caption={t("diagnostics.steps.heading")}
            rows={[
              [t("diagnostics.steps.dispatch"), a.stepsByDisposition.dispatch],
              [t("diagnostics.steps.skipped"), a.stepsByDisposition.skipped],
              [
                t("diagnostics.steps.uncovered"),
                a.stepsByDisposition.uncovered,
              ],
            ]}
          />
          <Counts
            caption={t("diagnostics.timeToAcknowledge")}
            rows={[
              [t("diagnostics.ack.under1m"), a.timeToAcknowledge.under1m],
              [t("diagnostics.ack.under5m"), a.timeToAcknowledge.under5m],
              [t("diagnostics.ack.under15m"), a.timeToAcknowledge.under15m],
              [t("diagnostics.ack.under1h"), a.timeToAcknowledge.under1h],
              [t("diagnostics.ack.over1h"), a.timeToAcknowledge.over1h],
            ]}
          />
          <Counts
            caption={t("diagnostics.depth")}
            rows={[
              ["1", a.escalationDepth.one],
              ["2", a.escalationDepth.two],
              ["3+", a.escalationDepth.threeOrMore],
            ]}
          />
          <ChannelTable
            caption={t("diagnostics.attempts")}
            byChannel={a.attemptsByChannel}
            columns={{
              in_flight: t("incidents.outcomes.in_flight"),
              accepted: t("incidents.outcomes.accepted"),
              failed: t("incidents.outcomes.failed"),
              unknown: t("incidents.outcomes.unknown"),
            }}
            t={t}
          />
        </>
      ) : (
        <Unavailable heading={t("diagnostics.activity")} t={t} />
      )}
    </>
  );
}
function AttentionSection({ report, t }: { report: Report; t: Text }) {
  const { attention, readiness, faults } = report;
  const summary = attentionSummary(report);
  const health: Record<string, string> = {
    database_unavailable: t("diagnostics.health.database_unavailable"),
    scheduler_unavailable: t("diagnostics.health.scheduler_unavailable"),
    scheduler_stalled: t("diagnostics.health.scheduler_stalled"),
    paging_overdue: t("diagnostics.health.paging_overdue"),
    jobs_overdue: t("diagnostics.health.jobs_overdue"),
    outbox_overdue: t("diagnostics.health.outbox_overdue"),
  };
  const faultLabels: Record<string, string> = {
    "job.attempt_failed": t("diagnostics.faults.attemptFailed"),
    "job.failed": t("diagnostics.faults.jobFailed"),
    "loop.failed": t("diagnostics.faults.loopFailed"),
    "request.failed": t("diagnostics.faults.requestFailed"),
  };
  const workRows = (counts: Partial<Record<WorkKind, number>>) =>
    nonZero(
      entries(counts).map(([kind, value]) => [workLabel(kind, t), value]),
    );
  return (
    <>
      {summary.items === 0 && !summary.unavailable && (
        <p>{t("diagnostics.nothing")}</p>
      )}
      {!attention && <Unavailable heading={t("diagnostics.lastWeek")} t={t} />}
      {attention && (
        <>
          <ChannelTable
            caption={t("diagnostics.failedDeliveries")}
            byChannel={attention.failedDeliveries}
            columns={{
              invalid_configuration: t(
                "diagnostics.failures.invalid_configuration",
              ),
              secret_unavailable: t(
                "metrics.providerReasons.secret_unavailable",
              ),
              provider_rejected: t("diagnostics.failures.provider_rejected"),
              unknown: t("incidents.outcomes.unknown"),
            }}
            t={t}
          />
          <Counts
            caption={t("diagnostics.lastWeek")}
            rows={nonZero([
              [t("diagnostics.uncoveredSteps"), attention.uncoveredSteps],
              [t("diagnostics.exhaustedPages"), attention.exhaustedPages],
            ])}
          />
          <Counts
            caption={t("diagnostics.failedWork")}
            rows={workRows(attention.failedWork)}
          />
        </>
      )}
      {!readiness && <Unavailable heading={t("diagnostics.readiness")} t={t} />}
      {readiness && !readiness.ready && (
        <>
          <p role="alert">{t("diagnostics.notReady")}</p>
          <ul>
            {readiness.reasons.map((reason) => (
              <li key={reason}>{health[reason]}</li>
            ))}
          </ul>
        </>
      )}
      <p>
        {t("diagnostics.since")}: {faults.since}
      </p>
      <Counts
        caption={t("diagnostics.faultsHeading")}
        rows={nonZero(
          entries(faults.counts).map(
            ([kind, value]): Row => [faultLabels[kind], value],
          ),
        )}
      />
      <Counts
        caption={t("diagnostics.failedWorkByKind")}
        rows={workRows(faults.failedWork)}
      />
    </>
  );
}
function CopyReport({ report, t }: { report: Report; t: Text }) {
  const [status, setStatus] = useState<"copied" | "failed">();
  const text = JSON.stringify(report, null, 2);
  return (
    <>
      <p>
        <button
          type="button"
          onClick={() => {
            setStatus(undefined);
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(text))
              .then(() => setStatus("copied"))
              .catch(() => setStatus("failed"));
          }}
        >
          {t("diagnostics.copy")}
        </button>
        {status === "copied" && (
          <span role="status"> {t("diagnostics.copied")}</span>
        )}
        {status === "failed" && (
          <span role="alert"> {t("diagnostics.copyError")}</span>
        )}
      </p>
      {status === "failed" && (
        <textarea
          aria-label={t("diagnostics.reportText")}
          readOnly
          value={text}
          rows={12}
          style={{ width: "100%", fontFamily: "monospace" }}
        />
      )}
    </>
  );
}
function SharingPanel({
  sharing,
  t,
}: {
  sharing: DiagnosticsSharing;
  t: Text;
}) {
  return (
    <>
      <h2>{t("diagnostics.sharingHeading")}</h2>
      {sharing.sharing === "on" ? (
        <>
          <p>{t("diagnostics.sharingOn")}</p>
          {sharing.installId && (
            <p>
              {t("diagnostics.installId")}: <code>{sharing.installId}</code>{" "}
              {t("diagnostics.installIdHelp")}
            </p>
          )}
        </>
      ) : (
        <p>{t("diagnostics.sharingOff")}</p>
      )}
    </>
  );
}
/** Read-only summary for administrators. The server, not this page, shares the daily report. */
export function DiagnosticsScreen({
  client,
  t,
}: {
  client: DiagnosticsClient;
  t: Text;
}) {
  const [loaded, setLoaded] = useState<{
    client: DiagnosticsClient;
    report: Report;
    sharing?: DiagnosticsSharing;
  }>();
  const [error, setError] = useState(false),
    [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    setError(false);
    try {
      const [report, sharing] = await Promise.all([
        client.report(),
        client.sharing().catch(() => undefined),
      ]);
      if (current === generation.current)
        setLoaded({ client, report, sharing });
    } catch {
      if (current === generation.current) setError(true);
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [client]);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current++;
    };
  }, [refresh]);
  const report = loaded?.client === client ? loaded.report : undefined;
  const sharing = loaded?.client === client ? loaded.sharing : undefined;
  return (
    <section aria-label={t("diagnostics.heading")}>
      <h1>{t("diagnostics.heading")}</h1>
      <p>{t("diagnostics.guidance")}</p>
      {loading && <p role="status">{t("ack.loading")}</p>}
      {error && <p role="alert">{t("diagnostics.error")}</p>}
      <button disabled={loading} onClick={() => void refresh()}>
        {t("sources.refresh")}
      </button>
      {report && (
        <>
          <p>
            {t("diagnostics.release")}: {report.release} ·{" "}
            {t("diagnostics.generatedAt")}: {report.generatedAt}
          </p>
          <h2>{t("diagnostics.setup")}</h2>
          <SetupSection setup={report.setup} t={t} />
          <h2>{t("diagnostics.usage")}</h2>
          <UsageSection report={report} t={t} />
          <h2>{t("diagnostics.attention")}</h2>
          <AttentionSection report={report} t={t} />
          <CopyReport report={report} t={t} />
          {sharing && <SharingPanel sharing={sharing} t={t} />}
        </>
      )}
    </section>
  );
}
