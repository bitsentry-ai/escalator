import test from "node:test";
import assert from "node:assert/strict";
import { metricsClient, probesClient } from "../src/routes/clients.js";
import { LocalAuthClient } from "../src/auth/auth-client.js";

// Query input travels in the URL, so credential-bearing calls must be mutations.
test("monitoring credentials are sent as a mutation body, never as query input", async () => {
  const cases = [
    {
      create: metricsClient,
      input: {
        name: "Prometheus",
        kind: "metrics",
        credentials: { authorization: "Bearer fixture" },
      },
    },
    {
      create: probesClient,
      input: {
        name: "API",
        kind: "http-probe",
        credentials: { header: "authorization", value: "Bearer fixture" },
      },
    },
  ] as const;
  for (const { create, input } of cases) {
    const received: { url: string; body: unknown }[] = [];
    const client = create(
      new LocalAuthClient(async (url, options) => {
        received.push({ url: String(url), body: options?.body });
        return Response.json({
          result: { data: { csrf: "a".repeat(43), user: null } },
        });
      }),
    );
    await client.createMonitoringSecret!(input);
    assert.deepEqual(received, [
      { url: "/trpc/auth.session", body: undefined },
      { url: "/trpc/monitoringSecrets.create", body: JSON.stringify(input) },
    ]);
  }
});
