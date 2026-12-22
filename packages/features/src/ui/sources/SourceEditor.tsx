import { useState, type FormEvent } from "react";
import {
  needsManualProviderRecovery,
  usesProviderSignature,
  type SignalSource,
  type Service,
  type Environment,
} from "../../contracts/index.js";
import type { SourcesClient } from "../sources-client.js";
import { MonitoringSecretPicker } from "../monitoring/MonitoringSecretPicker.js";
import { MonitoringCredentialForm } from "../monitoring/MonitoringCredentialForm.js";
import { styles } from "../incidents/styles.js";
import { readSourceForm, readProviderForm } from "./form.js";
import {
  SaveError,
  ServiceEnvironmentFields,
  useSubmitState,
} from "../shared/editor-helpers.js";
export function SourceEditor({
  client,
  initial,
  services,
  environments,
  canManage,
  onSaved,
  t,
}: {
  client: SourcesClient;
  initial?: SignalSource;
  services: Service[];
  environments: Environment[];
  canManage: boolean;
  onSaved: (source: SignalSource) => void;
  t: (key: string) => string;
}) {
  const [mode, setMode] = useState("generic");
  const [secret, setSecret] = useState(initial?.authSecretId ?? "");
  const [revision, setRevision] = useState(0);
  const { pending, error, run } = useSubmitState(
    "sources.error",
    Boolean(initial),
  );
  const managed =
    initial && ["probe", "heartbeat", "metrics"].includes(initial.kind);
  const signed = initial?.intake
    ? usesProviderSignature(initial.intake)
    : mode === "sentry-hmac" || mode === "grafana-hmac";
  const manual = initial?.intake
    ? needsManualProviderRecovery(initial.intake)
    : mode === "sentry-hmac" || mode === "glitchtip";
  async function save(event: FormEvent<HTMLFormElement>, provider = false) {
    event.preventDefault();
    if (!canManage || managed) return;
    const form = new FormData(event.currentTarget);
    await run(() => {
      if (provider && initial)
        return client.updateProvider(readProviderForm(form, initial));
      const command = readSourceForm(form, initial);
      if (command.kind === "update") return client.update(command.input);
      if (command.kind === "generic") return client.create(command.input);
      return client.createProvider(command.input);
    }, onSaved);
  }
  if (managed) return <p>{t("sources.managed")}</p>;
  const credential = canManage ? (
    <MonitoringSecretPicker
      key={revision}
      client={client}
      name="authSecretId"
      value={secret}
      onChange={setSecret}
      disabled={pending}
      t={t}
    />
  ) : (
    <p>
      {t("monitoring.retainedReference")}: {secret}
    </p>
  );
  return (
    <article style={styles.card}>
      <h2>{initial?.name ?? t("sources.create")}</h2>
      {initial && (
        <p>
          {t("probes.version")} {initial.version} · {initial.kind}
        </p>
      )}
      <form onSubmit={(event) => void save(event)}>
        <fieldset disabled={!canManage || pending} style={styles.form}>
          <label style={styles.label}>
            {t("sources.name")}
            <input
              style={styles.input}
              name="name"
              required
              maxLength={200}
              defaultValue={initial?.name}
            />
          </label>
          {!initial && (
            <>
              <ServiceEnvironmentFields
                services={services}
                environments={environments}
                t={t}
              />
              <label style={styles.label}>
                {t("sources.mode")}
                <select
                  style={styles.input}
                  name="mode"
                  value={mode}
                  onChange={(event) => {
                    setMode(event.target.value);
                    setSecret("");
                  }}
                >
                  <option value="generic">{t("sources.generic")}</option>
                  <option value="sentry-hmac">Sentry HMAC</option>
                  <option value="glitchtip">GlitchTip</option>
                  <option value="grafana-bearer">Grafana Bearer</option>
                  <option value="grafana-hmac">Grafana HMAC</option>
                </select>
              </label>
              {mode === "glitchtip" && (
                <label style={styles.label}>
                  {t("sources.origin")}
                  <input
                    style={styles.input}
                    name="origin"
                    type="url"
                    required
                    maxLength={2048}
                  />
                </label>
              )}
              {signed && credential}
            </>
          )}
          <label style={styles.label}>
            {t("sources.grouping")}
            <select
              style={styles.input}
              name="grouping"
              defaultValue={initial?.grouping ?? "source-fingerprint"}
            >
              <option value="source-fingerprint">
                {t("sources.byFingerprint")}
              </option>
              <option value="fingerprint">{t("sources.acrossSources")}</option>
            </select>
          </label>
          <label style={styles.label}>
            {t("sources.recovery")}
            <select
              style={styles.input}
              name="recovery"
              defaultValue={
                manual ? "manual" : (initial?.recovery ?? "explicit")
              }
            >
              {!manual && (
                <option value="explicit">{t("sources.explicit")}</option>
              )}
              <option value="manual">{t("sources.manual")}</option>
            </select>
          </label>
          {manual && <p>{t("sources.manualHelp")}</p>}
          <label style={styles.label}>
            {t("sources.hold")}
            <input
              style={styles.input}
              name="hold"
              type="number"
              min={0}
              max={86400}
              step={1}
              required
              defaultValue={initial?.recoveryHoldSeconds ?? 60}
            />
          </label>
          {initial && (
            <label>
              <input
                name="enabled"
                type="checkbox"
                defaultChecked={initial.enabled}
              />{" "}
              {t("probes.enabled")}
            </label>
          )}
          {canManage && (
            <button type="submit" style={styles.button}>
              {t("sources.save")}
            </button>
          )}
        </fieldset>
      </form>
      <SaveError
        error={error}
        onLoad={() =>
          initial && void run(() => client.get({ id: initial.id }), onSaved)
        }
        t={t}
      />
      {initial?.intake && (
        <form onSubmit={(event) => void save(event, true)}>
          <fieldset disabled={!canManage || pending} style={styles.form}>
            <legend>{t("sources.providerConfig")}</legend>
            {initial.intake.mode === "glitchtip" && (
              <label style={styles.label}>
                {t("sources.origin")}
                <input
                  style={styles.input}
                  name="origin"
                  type="url"
                  required
                  maxLength={2048}
                  defaultValue={initial.intake.trackerOrigin}
                />
              </label>
            )}
            {signed && credential}
            {canManage && (signed || initial.intake.mode === "glitchtip") && (
              <button style={styles.button} type="submit">
                {t("sources.saveProvider")}
              </button>
            )}
          </fieldset>
        </form>
      )}
      {canManage && signed && (
        <MonitoringCredentialForm
          client={client}
          kind="provider-signing"
          t={t}
          onCreated={(value) => {
            setSecret(value.id);
            setRevision((value) => value + 1);
          }}
        />
      )}
      {pending && <p role="status">{t("settings.saving")}</p>}
      <p>{t("sources.audit")}</p>
    </article>
  );
}
