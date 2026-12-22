import test from "node:test";
import assert from "node:assert/strict";
import { coverageInput, policyInput } from "../src/ui/retention/form.js";
import { replayRetentionPolicySchema } from "../src/contracts/index.js";
const query = {
  kind: "probe" as const,
  id: "probe",
  startAt: "2026-10-01T00:00:00.000Z",
  endAt: "2026-10-02T00:00:00.000Z",
  visibleAt: "2026-10-02T00:00:00.000Z",
};
test("retention forms preserve the edit version and convert MiB without accepting empty or unsafe input", () => {
  const configured = replayRetentionPolicySchema.parse({
    workspaceId: "team",
    version: 7,
    days: 30,
    maxBytes: 1024 ** 3,
    updatedAt: query.endAt,
  });
  assert.deepEqual(policyInput("14", "1.5", configured), {
    days: 14,
    maxBytes: 1572864,
    expectedVersion: 7,
  });
  for (const [days, mib] of [
    ["", "1"],
    ["1", ""],
    ["1.5", "1"],
    ["1", "Infinity"],
    ["1", "0"],
  ])
    assert.throws(() => policyInput(days!, mib!, null));
  assert.equal(policyInput("30", "5120", null).expectedVersion, null);
});
test("coverage forms enforce a bounded past window and explicit evidence cutoff", () => {
  assert.deepEqual(
    coverageInput(
      "probe",
      "probe",
      query.startAt,
      query.endAt,
      query.visibleAt,
    ),
    query,
  );
  for (const [start, end, cutoff] of [
    ["bad", query.endAt, query.visibleAt],
    ["2026-02-30T10:00", query.endAt, query.visibleAt],
    [query.endAt, query.startAt, query.visibleAt],
    ["2026-08-01T00:00:00Z", query.endAt, query.visibleAt],
    [query.startAt, query.endAt, query.startAt],
  ])
    assert.throws(() => coverageInput("probe", "probe", start!, end!, cutoff!));
});
