import { useEffect, useState } from "react";

export function useAsyncResource<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError(false);
    setLoading(true);
    void load()
      .then((value) => {
        if (active) setData(value);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [...deps, reload]);
  return {
    data,
    loading,
    error,
    refresh: () => setReload((value) => value + 1),
  };
}
