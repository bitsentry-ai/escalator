import test from "node:test";
import assert from "node:assert/strict";
import {
  attentionSummary,
  nextSetupStep,
} from "../src/ui/diagnostics/summary.js";
import {
  deliveryFailureSchema,
  countedFaultKindSchema,
  pagingChannelSchema,
  setupMilestones,
  workKindSchema,
} from "../src/contracts/index.js";

const zeros = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
const setupWith = (done: number) =>
  Object.fromEntries(
    setupMilestones.map((milestone, index) => [milestone, index < done]),
  ) as Record<(typeof setupMilestones)[number], boolean>;
const deliveries = (reasons: Partial<Record<string, number>>) =>
  Object.fromEntries(
    pagingChannelSchema.options.map((channel) => [
      channel,
      {
        ...zeros(deliveryFailureSchema.options),
        ...(channel === "pushover" ? reasons : {}),
      },
    ]),
  ) as Record<
    (typeof pagingChannelSchema.options)[number],
    Record<(typeof deliveryFailureSchema.options)[number], number>
  >;
const faults = {
  since: "2026-12-01T00:00:00.000Z",
  counts: zeros(countedFaultKindSchema.options),
  failedWork: zeros(workKindSchema.options),
};
const quietAttention = {
  windowDays: 7 as const,
  failedDeliveries: deliveries({}),
  uncoveredSteps: 0,
  exhaustedPages: 0,
  failedWork: zeros(workKindSchema.options),
};

test("next setup step is the first milestone not done, in checklist order", () => {
  assert.equal(nextSetupStep(setupWith(0)), "service");
  assert.equal(nextSetupStep(setupWith(4)), "schedule");
  assert.equal(nextSetupStep({ ...setupWith(10), contact: false }), "contact");
  assert.equal(nextSetupStep(setupWith(10)), null);
});

test("a quiet server has nothing that needs attention", () => {
  assert.deepEqual(
    attentionSummary({
      attention: quietAttention,
      readiness: { ready: true, reasons: [] },
      faults,
    }),
    { items: 0, unavailable: false },
  );
});

test("attention counts each failure once, taking the larger of stored and in-memory failed work", () => {
  assert.deepEqual(
    attentionSummary({
      attention: {
        ...quietAttention,
        failedDeliveries: deliveries({ unknown: 1, provider_rejected: 2 }),
        uncoveredSteps: 3,
        exhaustedPages: 1,
        failedWork: { ...quietAttention.failedWork, "paging.send": 2 },
      },
      readiness: { ready: false, reasons: ["jobs_overdue", "paging_overdue"] },
      faults: {
        ...faults,
        counts: { ...faults.counts, "job.failed": 4, "loop.failed": 1 },
        failedWork: { ...faults.failedWork, "paging.send": 4 },
      },
    }),
    { items: 14, unavailable: false },
  );
});

test("attempts that may still succeed are never counted", () => {
  assert.deepEqual(
    attentionSummary({
      attention: quietAttention,
      readiness: { ready: true, reasons: [] },
      faults: {
        ...faults,
        counts: { ...faults.counts, "job.attempt_failed": 5 },
      },
    }),
    { items: 0, unavailable: false },
  );
});

test("a repeating job that used its retries counts even though its row is not failed", () => {
  const rearmed = {
    ...faults,
    counts: { ...faults.counts, "job.failed": 2 },
    failedWork: { ...faults.failedWork, "probe.execute": 2 },
  };
  assert.deepEqual(
    attentionSummary({
      attention: quietAttention,
      readiness: { ready: true, reasons: [] },
      faults: rearmed,
    }),
    { items: 2, unavailable: false },
  );
  assert.deepEqual(
    attentionSummary({
      attention: null,
      readiness: { ready: true, reasons: [] },
      faults: rearmed,
    }),
    { items: 2, unavailable: true },
  );
});

test("a section that could not be read is flagged, not counted as zero", () => {
  assert.deepEqual(
    attentionSummary({ attention: null, readiness: null, faults }),
    { items: 0, unavailable: true },
  );
  assert.deepEqual(
    attentionSummary({
      attention: quietAttention,
      readiness: { ready: false, reasons: [] },
      faults,
    }),
    { items: 1, unavailable: false },
  );
});
