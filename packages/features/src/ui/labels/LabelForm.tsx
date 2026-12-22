import { useState } from "react";
import {
  incidentLabelInputSchema,
  type IncidentLabel,
  type OperationalIncident,
} from "../../contracts/index.js";
import type { LabelsClient } from "./client.js";
import { styles } from "../incidents/styles.js";
import { SaveError, useSubmitState } from "../shared/editor-helpers.js";
function labelHeading(editing: boolean, missed: boolean): string {
  if (editing) return "labels.edit";
  return missed ? "labels.missed" : "labels.incidentReview";
}
type Scope = {
  serviceId: string;
  environmentId: string;
  stream: { kind: "metric" | "probe" | "signal"; id: string };
};
export function LabelForm({
  client,
  scope,
  incident,
  value,
  onSaved,
  onLoad,
  t,
}: {
  client: LabelsClient;
  scope: Scope;
  incident?: OperationalIncident;
  value?: IncidentLabel;
  onSaved: (value: IncidentLabel) => void;
  onLoad: (value: IncidentLabel | undefined) => void;
  t: (key: string) => string;
}) {
  const [summary, setSummary] = useState(value?.summary ?? "");
  const [start, setStart] = useState(
    (value?.startedAt ?? incident?.openedAt ?? "").replace(/Z$/, ""),
  );
  const [end, setEnd] = useState(
    (
      value?.endedAt ??
      (incident ? (incident.resolvedAt ?? new Date().toISOString()) : "")
    ).replace(/Z$/, ""),
  );
  const [outcome, setOutcome] = useState<"actionable" | "noise">(
    value?.outcome ?? "actionable",
  );
  const { pending, error, run } = useSubmitState(
    "labels.saveError",
    Boolean(value),
  );
  const incidentId = value ? value.incidentId : (incident?.id ?? null);
  function save() {
    void run(async () => {
      const input = incidentLabelInputSchema.parse({
        ...scope,
        incidentId,
        origin: incidentId === null ? "missed_incident" : "incident_review",
        summary,
        outcome,
        startedAt: new Date(start + "Z").toISOString(),
        endedAt: new Date(end + "Z").toISOString(),
      });
      return value
        ? client.edit({
            id: value.id,
            expectedRevision: value.revision,
            input,
          })
        : client.create(input);
    }, onSaved);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      style={styles.card}
    >
      <h3>{t(labelHeading(Boolean(value), incidentId === null))}</h3>
      <fieldset disabled={pending} style={styles.form}>
        <label style={styles.label}>
          {t("labels.startedAt")}
          <input
            required
            type="datetime-local"
            step="0.001"
            value={start}
            onChange={(event) => setStart(event.target.value)}
            style={styles.input}
          />
        </label>
        <label style={styles.label}>
          {t("labels.endedAt")}
          <input
            required
            type="datetime-local"
            step="0.001"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            style={styles.input}
          />
        </label>
        <p>{t("labels.timeHelp")}</p>
        {incidentId !== null && (
          <label style={styles.label}>
            {t("labels.outcome")}
            <select
              value={outcome}
              onChange={(event) =>
                setOutcome(event.target.value as "actionable" | "noise")
              }
              style={styles.input}
            >
              <option value="actionable">{t("labels.actionable")}</option>
              <option value="noise">{t("labels.noise")}</option>
            </select>
          </label>
        )}
        <label style={styles.label}>
          {t("labels.summary")}
          <textarea
            required
            maxLength={2000}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            style={styles.input}
          />
        </label>
        <button type="submit" style={styles.button}>
          {t("labels.saveDraft")}
        </button>
      </fieldset>
      <SaveError
        error={error}
        onLoad={() =>
          value && void run(() => client.get({ id: value.id }), onLoad)
        }
        t={t}
      />
    </form>
  );
}
