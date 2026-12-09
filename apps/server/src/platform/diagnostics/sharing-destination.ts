/** Where the daily report goes. An empty token turns sharing off everywhere. No
 * environment variable can change either value. */
export const sharingDestination = Object.freeze({
  host: "https://eu.i.posthog.com",
  token: "",
});
