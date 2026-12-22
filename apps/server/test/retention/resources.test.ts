import test from "node:test";
import assert from "node:assert/strict";
import { StandaloneRetentionResources } from "../../src/features/retention/resources.js";
test("a pool error cannot crash the host and shutdown closes the pool", async () => {
  const resources = new StandaloneRetentionResources(
    "postgres://invalid.test/disposable",
    () => {
      throw new Error("observer");
    },
  );
  resources.pool.emit("error", new Error("unavailable"));
  await resources.onApplicationShutdown();
  assert.equal(resources.pool.ended, true);
  assert.throws(() => new StandaloneRetentionResources("", () => {}));
});
