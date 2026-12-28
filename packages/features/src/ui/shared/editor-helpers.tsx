import { useEffect, useRef, useState } from "react";
import type { Environment, Service } from "../../contracts/index.js";
import { styles } from "../incidents/styles.js";

const CONFLICT = "conflict.message";
/** Rows just created or fetched come first; the listed page may not hold them yet. */
export function mergeById<T extends { id: string }>(
  fresh: readonly T[],
  listed: readonly T[],
): T[] {
  return [
    ...fresh,
    ...listed.filter((row) => !fresh.some((item) => item.id === row.id)),
  ];
}
/** Save state for an editor; `error` is a translation key. With `reloadable`, a
 * save refused because the item changed (HTTP 409) says so until it is loaded. */
export function useSubmitState(failed: string, reloadable = false) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function run<T>(
    work: () => Promise<T>,
    onSuccess: (value: T) => void,
  ): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      const value = await work();
      if (alive.current) onSuccess(value);
    } catch (cause) {
      const status = (cause as { data?: { httpStatus?: number } } | undefined)
        ?.data?.httpStatus;
      if (alive.current)
        setError(
          error === CONFLICT || (reloadable && status === 409)
            ? CONFLICT
            : failed,
        );
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  return { pending, error, setError, run };
}

export function SaveError({
  error,
  onLoad,
  t,
}: {
  error: string | undefined;
  onLoad: () => void;
  t: (key: string) => string;
}) {
  if (!error) return null;
  return (
    <div role="alert">
      <p>{t(error)}</p>
      {error === CONFLICT && (
        <button type="button" style={styles.button} onClick={onLoad}>
          {t("conflict.load")}
        </button>
      )}
    </div>
  );
}

/** Contacts and working hours have no read by id, so page through their list. */
export async function readFromList<T extends { id: string }>(
  list: (page: {
    limit: number;
    after?: string;
  }) => Promise<{ items: T[]; next: string | null }>,
  id: string,
): Promise<T> {
  let after: string | undefined;
  for (;;) {
    const page = await list({ limit: 50, after });
    const found = page.items.find((item) => item.id === id);
    if (found) return found;
    if (!page.next) throw new Error("Item not found");
    after = page.next;
  }
}

export function ServiceEnvironmentFields({
  services,
  environments,
  t,
}: {
  services: readonly Service[];
  environments: readonly Environment[];
  t: (key: string) => string;
}) {
  return (
    <>
      <label style={styles.label}>
        {t("probes.service")}
        <select style={styles.input} name="service" required defaultValue="">
          <option value="">{t("probes.choose")}</option>
          {services
            .filter((service) => service.enabled)
            .map((service) => (
              <option key={service.id} value={service.id}>
                {service.name}
              </option>
            ))}
        </select>
      </label>
      <label style={styles.label}>
        {t("probes.environment")}
        <select
          style={styles.input}
          name="environment"
          required
          defaultValue=""
        >
          <option value="">{t("probes.choose")}</option>
          {environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environment.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
