import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { WorkPoller } from "../dist/esm/application/index.js";
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
test(
  "stopping drains the current attempt without overlapping or claiming another item",
  { timeout: 3000 },
  async () => {
    const entered = deferred();
    const finish = deferred();
    const queue = ["first", "second"];
    const poller = new WorkPoller(
      async () => {
        queue.shift();
        entered.resolve();
        await finish.promise;
        return "completed";
      },
      { intervalMs: 1, batchSize: 10, onError() {} },
    );
    poller.start();
    poller.start();
    await entered.promise;
    const stop = poller.stop();
    assert.throws(() => poller.start(), /stopping/);
    let stopped = false;
    void stop.then(() => {
      stopped = true;
    });
    await delay(10);
    assert.equal(stopped, false);
    assert.deepEqual(queue, ["second"]);
    finish.resolve();
    await stop;
    await delay(10);
    assert.deepEqual(queue, ["second"]);
  },
);
test(
  "poller retries after an adapter failure, even when its error reporter throws",
  { timeout: 3000 },
  async () => {
    const recovered = deferred();
    let online = false;
    const poller = new WorkPoller(
      async () => {
        if (!online) {
          online = true;
          throw new Error("database unavailable");
        }
        recovered.resolve();
        return "idle";
      },
      {
        intervalMs: 1,
        batchSize: 2,
        onError() {
          throw new Error("logger unavailable");
        },
      },
    );
    poller.start();
    await recovered.promise;
    await poller.stop();
  },
);
test(
  "shutdown requested by an attempt still waits for that attempt",
  { timeout: 3000 },
  async () => {
    const entered = deferred();
    const finish = deferred();
    let stopped = false;
    const poller = new WorkPoller(
      async () => {
        void poller.stop().then(() => {
          stopped = true;
        });
        entered.resolve();
        await finish.promise;
        return "completed";
      },
      { intervalMs: 1, batchSize: 1, onError() {} },
    );
    poller.start();
    await entered.promise;
    await delay(10);
    assert.equal(stopped, false);
    finish.resolve();
    await poller.stop();
    assert.equal(stopped, true);
  },
);
