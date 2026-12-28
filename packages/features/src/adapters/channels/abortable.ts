/** Settles with the operation, or rejects with `failure()` as soon as the signal aborts. */
export function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  failure: () => Error,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(failure());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
