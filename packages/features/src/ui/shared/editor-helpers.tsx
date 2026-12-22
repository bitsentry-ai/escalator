import { useEffect, useRef, useState } from "react";
import type { Environment, Service } from "../../contracts/index.js";
import { styles } from "../incidents/styles.js";

export function useSubmitState<E = boolean>(initialError: E) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<E>(initialError);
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
    onFailure: E,
  ): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(initialError);
    try {
      const value = await work();
      if (alive.current) onSuccess(value);
    } catch {
      if (alive.current) setError(onFailure);
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  return { pending, error, setError, run };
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
