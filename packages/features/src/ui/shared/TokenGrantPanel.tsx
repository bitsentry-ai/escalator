import { useCallback, useEffect, useRef, useState } from "react";
import type { ProbePageInput } from "../probes-client.js";
import { useIncidentCollection as useCollection } from "../incidents/useIncidentCollection.js";
import { styles } from "../incidents/styles.js";

export interface GrantSummary {
  id: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface IssuedGrantValue {
  value: string;
  expiresAt: string;
  labelKey?: string;
  noticeKey?: string;
}

/** Mounted only for administrators. Issued values live only in this component's memory. */
export function TokenGrantPanel({
  scopeKey,
  helpKey,
  issueDisabled = false,
  listGrants,
  issueGrant,
  revokeGrant,
  t,
}: {
  scopeKey: readonly unknown[];
  helpKey: string;
  issueDisabled?: boolean;
  listGrants: (
    page: ProbePageInput,
  ) => Promise<{ items: GrantSummary[]; next: string | null }>;
  issueGrant: (days: number) => Promise<IssuedGrantValue>;
  revokeGrant: (id: string) => Promise<unknown>;
  t: (key: string) => string;
}) {
  const fetch = useCallback(
    (page: ProbePageInput) => listGrants(page),
    [listGrants],
  );
  const grants = useCollection(fetch);
  const [issued, setIssued] = useState<IssuedGrantValue>();
  const [days, setDays] = useState("30");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const busy = useRef(false);
  useEffect(() => {
    generation.current++;
    busy.current = false;
    setIssued(undefined);
    setPending(false);
    setError(false);
    return () => {
      generation.current++;
    };
  }, scopeKey);

  async function write(id?: string) {
    if (busy.current) return;
    const current = generation.current;
    busy.current = true;
    setPending(true);
    setError(false);
    setIssued(undefined);
    try {
      if (id) await revokeGrant(id);
      else {
        const result = await issueGrant(Number(days));
        if (current === generation.current) setIssued(result);
      }
      if (current === generation.current) grants.refresh();
    } catch {
      if (current === generation.current) setError(true);
    } finally {
      if (current === generation.current) {
        busy.current = false;
        setPending(false);
      }
    }
  }

  return (
    <section style={styles.card}>
      <h3>{t("sources.grants")}</h3>
      <p>{t(helpKey)}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void write();
        }}
      >
        <fieldset disabled={pending || issueDisabled}>
          <label>
            {t("sources.expiryDays")}{" "}
            <input
              type="number"
              min={1}
              max={90}
              step={1}
              required
              value={days}
              onChange={(event) => setDays(event.target.value)}
            />
          </label>
          <button style={styles.button} type="submit">
            {t("sources.issue")}
          </button>
        </fieldset>
      </form>
      {issued && (
        <aside>
          <p>{t(issued.noticeKey ?? "sources.once")}</p>
          <input
            aria-label={t(issued.labelKey ?? "sources.token")}
            value={issued.value}
            readOnly
            autoComplete="off"
            spellCheck={false}
          />
          <p>
            {t("sources.expires")}{" "}
            <time dateTime={issued.expiresAt}>{issued.expiresAt}</time>
          </p>
          <button style={styles.button} onClick={() => setIssued(undefined)}>
            {t("sources.dismiss")}
          </button>
        </aside>
      )}
      {(error || grants.error) && <p role="alert">{t("sources.error")}</p>}
      {(pending || grants.loading) && (
        <p role="status">{t("sources.loading")}</p>
      )}
      <button
        style={styles.button}
        disabled={pending || grants.loading}
        onClick={grants.refresh}
      >
        {t("sources.refresh")}
      </button>
      <ul>
        {grants.items.map((grant) => (
          <li key={grant.id}>
            {grant.id} · {t("sources.expires")}{" "}
            <time dateTime={grant.expiresAt}>{grant.expiresAt}</time>
            {grant.revokedAt ? (
              <>
                {" "}
                · {t("sources.revoked")}{" "}
                <time dateTime={grant.revokedAt}>{grant.revokedAt}</time>
              </>
            ) : (
              <button
                style={styles.button}
                disabled={pending}
                onClick={() => void write(grant.id)}
              >
                {t("sources.revoke")}
              </button>
            )}
          </li>
        ))}
      </ul>
      {grants.next && (
        <button
          style={styles.button}
          disabled={pending || grants.loading}
          onClick={() => void grants.more()}
        >
          {t("sources.moreGrants")}
        </button>
      )}
    </section>
  );
}
