import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { DurableWorkScheduler } from "../dist/esm/application/index.js";
const options = {
  leaseMs: 20000,
  timeoutMs: 10000,
  maxAttempts: 3,
  retryBaseMs: 100,
  retryMaxMs: 1000,
  token: () => "fixture",
  random: () => 0.5,
};
const lease = (input, kind) => ({
  ...input,
  id: `${kind}_${Math.random().toString(36).slice(2)}`,
  kind,
  payload: {},
  attempt: 1,
  dueAt: "2026-09-20T00:00:00.000Z",
  leaseExpiresAt: "2026-09-20T00:00:20.000Z",
});
const until = async (check) => {
  for (let index = 0; index < 200 && !check(); index++) await sleep(5);
  assert.ok(check());
};
function scheduler(store, jobConcurrency) {
  return new DurableWorkScheduler(
    store,
    "org_fixture",
    {
      job: new Map([
        ["paging.step", async () => ({ state: "completed" })],
        ["probe.execute", async () => ({ state: "completed" })],
      ]),
      outbox: new Map([["paging.send", async () => ({ state: "completed" })]]),
    },
    options,
    {
      intervalMs: 60_000,
      batchSize: 5,
      onError: () => {},
      jobLanes: [["paging.step"], ["probe.execute"]],
      jobConcurrency,
    },
  );
}
test("an idle queue keeps every worker healthy", async (t) => {
  const store = {
    async due() {
      return [];
    },
    async claim() {
      return undefined;
    },
    async settle() {
      return true;
    },
  };
  const work = scheduler(store, { "probe.execute": 3 });
  work.start();
  t.after(() => work.stop());
  await until(() => work.progress().laneAgeMs.every((age) => age !== null));
});
test("an offline database is reported and never looks healthy", async (t) => {
  const errors = [];
  const store = {
    async due() {
      throw new Error("offline");
    },
    async claim() {
      throw new Error("database offline");
    },
    async settle() {
      return true;
    },
  };
  const work = new DurableWorkScheduler(
    store,
    "org_fixture",
    {
      job: new Map([["paging.step", async () => ({ state: "completed" })]]),
      outbox: new Map([["paging.send", async () => ({ state: "completed" })]]),
    },
    options,
    {
      intervalMs: 60_000,
      batchSize: 5,
      onError: (queue) => errors.push(queue),
    },
  );
  work.start();
  t.after(() => work.stop());
  await until(() => errors.includes("job") && errors.includes("outbox"));
  assert.ok(work.progress().laneAgeMs.every((age) => age === null));
});
test("a send that hangs does not hold back the other pages", async (t) => {
  const queue = ["hangs", "second", "third"];
  const sent = [];
  let release;
  const hang = new Promise((resolve) => (release = resolve));
  const store = {
    async due(input) {
      return input.queue === "outbox"
        ? [{ kind: "paging.send", count: 3 }]
        : [];
    },
    async claim(input) {
      const id = input.queue === "outbox" && queue.shift();
      return id ? { ...lease(input, "paging.send"), id } : undefined;
    },
    async settle() {
      return true;
    },
  };
  const send = async ({ id }) => {
    if (id === "hangs") await hang;
    sent.push(id);
    return { state: "completed", outcome: "accepted" };
  };
  const work = new DurableWorkScheduler(
    store,
    "org_fixture",
    { job: new Map(), outbox: new Map([["paging.send", send]]) },
    options,
    { intervalMs: 60_000, batchSize: 5, onError: () => {} },
  );
  work.start();
  t.after(() => {
    release();
    return work.stop();
  });
  await until(() => sent.length === 2);
  assert.deepEqual(sent, ["second", "third"]);
});
test("a slow job peek cannot hold back outbox delivery", async (t) => {
  const sent = [];
  let releaseJob = () => {};
  const store = {
    async due(input) {
      if (input.queue === "job") {
        await new Promise((resolve) => {
          releaseJob = resolve;
        });
        return [];
      }
      return sent.length ? [] : [{ kind: "paging.send", count: 1 }];
    },
    async claim(input) {
      if (input.queue !== "outbox" || sent.length) return undefined;
      sent.push(input.kinds[0]);
      return lease(input, "paging.send");
    },
    async settle() {
      return true;
    },
  };
  const work = scheduler(store);
  work.start();
  t.after(() => work.stop());
  await until(() => sent.length === 1);
  releaseJob();
  await work.stop();
  assert.deepEqual(sent, ["paging.send"]);
});
test("a failing job peek reports only the job queue and both queues still deliver", async (t) => {
  const errors = [];
  const pending = { job: ["paging.step"], outbox: ["paging.send"] };
  const done = [];
  const store = {
    async due(input) {
      if (input.queue === "job") throw new Error("job scan failed");
      return pending.outbox.map((kind) => ({ kind, count: 1 }));
    },
    async claim(input) {
      const kind = pending[input.queue].shift();
      return kind ? lease(input, kind) : undefined;
    },
    async settle(claimed) {
      done.push(claimed.kind);
      return true;
    },
  };
  const work = new DurableWorkScheduler(
    store,
    "org_fixture",
    {
      job: new Map([["paging.step", async () => ({ state: "completed" })]]),
      outbox: new Map([["paging.send", async () => ({ state: "completed" })]]),
    },
    options,
    {
      intervalMs: 60_000,
      batchSize: 5,
      onError: (queue) => errors.push(queue),
    },
  );
  work.start();
  t.after(() => work.stop());
  await until(() => done.length === 2);
  await until(() => work.progress().laneAgeMs.every((age) => age !== null));
  await work.stop();
  assert.deepEqual(done.sort(), ["paging.send", "paging.step"]);
  assert.deepEqual(errors, ["job"]);
});
