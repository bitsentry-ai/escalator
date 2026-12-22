import type { FormEvent } from "react";
import type { Heartbeat, Service, Environment } from "../../contracts/index.js";
import type { HeartbeatsClient } from "../heartbeats-client.js";
import { styles } from "../incidents/styles.js";
import { readHeartbeatForm } from "./form.js";
import {
  ServiceEnvironmentFields,
  useSubmitState,
} from "../shared/editor-helpers.js";
export function HeartbeatEditor({
  client,
  initial,
  services,
  environments,
  canManage,
  onSaved,
  t,
}: {
  client: HeartbeatsClient;
  initial?: Heartbeat;
  services: Service[];
  environments: Environment[];
  canManage: boolean;
  onSaved: (value: Heartbeat) => void;
  t: (key: string) => string;
}) {
  const { pending, error, run } = useSubmitState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage) return;
    const data = new FormData(event.currentTarget);
    await run(
      () => {
        const command = readHeartbeatForm(data, initial);
        return command.kind === "create"
          ? client.create(command.input)
          : client.update(command.input);
      },
      onSaved,
      true,
    );
  }
  async function disable() {
    if (!canManage || !initial) return;
    await run(
      () => client.disable({ id: initial.id, expectedVersion: initial.version }),
      onSaved,
      true,
    );
  }
  return (
    <article style={styles.card}>
      <h2>{initial?.name ?? t("heartbeats.create")}</h2>
      {error && <p role="alert">{t("sources.error")}</p>}
      <form onSubmit={(event) => void save(event)}>
        <fieldset style={styles.form} disabled={!canManage || pending}>
          <label style={styles.label}>
            {t("probes.name")}
            <input
              style={styles.input}
              name="name"
              required
              maxLength={200}
              defaultValue={initial?.name}
            />
          </label>
          {!initial && (
            <ServiceEnvironmentFields
              services={services}
              environments={environments}
              t={t}
            />
          )}
          <label>
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={initial?.enabled ?? false}
            />{" "}
            {t("probes.enabled")}
          </label>
          <label style={styles.label}>
            {t("heartbeats.interval")}
            <input
              style={styles.input}
              name="interval"
              type="number"
              min={60}
              max={86400}
              step={1}
              required
              defaultValue={initial?.intervalSeconds ?? 60}
            />
          </label>
          <label style={styles.label}>
            {t("heartbeats.grace")}
            <input
              style={styles.input}
              name="grace"
              type="number"
              min={0}
              max={3600}
              step={1}
              required
              defaultValue={initial?.graceSeconds ?? 10}
            />
          </label>
          {canManage && (
            <button type="submit" style={styles.button}>
              {t("heartbeats.save")}
            </button>
          )}
        </fieldset>
      </form>
      {initial && (
        <p>
          {t("probes.version")} {initial.version}
        </p>
      )}
      {canManage && initial?.enabled && (
        <button
          style={styles.button}
          disabled={pending}
          onClick={() => void disable()}
        >
          {t("probes.disable")}
        </button>
      )}
      {pending && <p role="status">{t("settings.saving")}</p>}
      <p>{t("heartbeats.audit")}</p>
    </article>
  );
}
