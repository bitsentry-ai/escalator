import { SecretKeyRing } from "../../src/platform/secrets/keyring.js";
/** Temporary key material for tests only. */
export const testKeyRing = () =>
  SecretKeyRing.parse({
    version: 1,
    activeKeyId: "test",
    keys: { test: Buffer.alloc(32, 7).toString("base64") },
  });
