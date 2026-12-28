export const options = {
  leaseMs: 20000,
  timeoutMs: 10000,
  maxAttempts: 3,
  retryBaseMs: 100,
  retryMaxMs: 1000,
  token: () => "fixture",
  random: () => 0.5,
};
export function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
