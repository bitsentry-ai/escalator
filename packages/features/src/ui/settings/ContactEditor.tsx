import { useState } from "react";
import {
  writeContactSchema,
  pagingChannelSchema,
  type ChannelSecretOptions,
  type ConfiguredContact,
  type Responder,
  type WriteContactInput,
} from "../../contracts/index.js";
import type { PagingSettingsClient } from "../settings-client.js";
import { styles } from "../incidents/styles.js";
import {
  readFromList,
  SaveError,
  useSubmitState,
} from "../shared/editor-helpers.js";
import { channelLabel } from "./channel-label.js";
export function ContactEditor({
  initial,
  responders,
  secrets,
  client,
  onSaved,
  onLoad,
  onCancel,
  t,
}: {
  initial?: ConfiguredContact;
  responders: Responder[];
  secrets: ChannelSecretOptions["items"];
  client: Pick<PagingSettingsClient, "contacts" | "writeContact">;
  onSaved: () => void;
  onLoad: (value: ConfiguredContact) => void;
  onCancel: () => void;
  t: (key: string) => string;
}) {
  const [draft, setDraft] = useState<WriteContactInput>(() =>
    initial
      ? {
          id: initial.id,
          responderId: initial.responderId,
          channel: initial.channel,
          secretId: initial.secretId,
          enabled: initial.enabled,
          priority: initial.priority,
          expectedVersion: initial.version,
        }
      : {
          id: crypto.randomUUID(),
          responderId: responders.find((person) => person.enabled)?.id ?? "",
          channel: "pushover",
          secretId: "",
          enabled: true,
          priority: 0,
          expectedVersion: null,
        },
  );
  const { pending, error, run } = useSubmitState(
    "settings.saveError",
    Boolean(initial),
  );
  return (
    <section style={styles.card}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            async () => client.writeContact(writeContactSchema.parse(draft)),
            onSaved,
          );
        }}
      >
        <fieldset disabled={pending} style={styles.form}>
          <legend>{t("settings.contact")}</legend>
          <label style={styles.label}>
            {t("settings.responder")}
            <select
              required
              style={styles.input}
              value={draft.responderId}
              disabled={Boolean(initial)}
              onChange={(event) =>
                setDraft({ ...draft, responderId: event.target.value })
              }
            >
              <option value="">{t("settings.chooseResponder")}</option>
              {draft.responderId &&
                !responders.some(
                  (person) => person.id === draft.responderId,
                ) && (
                  <option value={draft.responderId}>{draft.responderId}</option>
                )}
              {responders.map((person) => (
                <option
                  key={person.id}
                  value={person.id}
                  disabled={!person.enabled}
                >
                  {person.displayName}
                </option>
              ))}
            </select>
          </label>
          <label style={styles.label}>
            {t("settings.channel")}
            <select
              style={styles.input}
              value={draft.channel}
              onChange={(event) => {
                const channel = pagingChannelSchema.parse(event.target.value);
                setDraft({ ...draft, channel, secretId: "" });
              }}
            >
              {pagingChannelSchema.options.map((channel) => (
                <option key={channel} value={channel}>
                  {channelLabel(channel, t)}
                </option>
              ))}
            </select>
          </label>
          <label style={styles.label}>
            {t("settings.credentialLabel")}
            <select
              required
              style={styles.input}
              value={draft.secretId}
              onChange={(event) =>
                setDraft({ ...draft, secretId: event.target.value })
              }
            >
              <option value="">{t("settings.chooseCredential")}</option>
              {draft.secretId &&
                !secrets.some(
                  (secret) =>
                    secret.id === draft.secretId &&
                    secret.channel === draft.channel,
                ) && (
                  <option value={draft.secretId}>
                    {t("settings.unlistedCredential")}
                  </option>
                )}
              {secrets
                .filter((secret) => secret.channel === draft.channel)
                .map((secret) => (
                  <option key={secret.id} value={secret.id}>
                    {secret.name}
                  </option>
                ))}
            </select>
          </label>
          <label style={styles.label}>
            {t("settings.priority")}
            <input
              style={styles.input}
              required
              type="number"
              min={0}
              max={1000}
              value={draft.priority}
              onChange={(event) =>
                setDraft({ ...draft, priority: Number(event.target.value) })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) =>
                setDraft({ ...draft, enabled: event.target.checked })
              }
            />
            {t("settings.enabled")}
          </label>
          <button style={styles.button} type="submit">
            {t("settings.save")}
          </button>
        </fieldset>
      </form>
      <button
        type="button"
        style={styles.button}
        disabled={pending}
        onClick={onCancel}
      >
        {t("settings.discard")}
      </button>
      {pending && <p role="status">{t("settings.saving")}</p>}
      <SaveError
        error={error}
        onLoad={() =>
          initial &&
          void run(() => readFromList(client.contacts, initial.id), onLoad)
        }
        t={t}
      />
    </section>
  );
}
