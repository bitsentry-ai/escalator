import test from "node:test";
import assert from "node:assert/strict";
import {
  executeInvestigationClaim,
  type InvestigationExecution,
} from "../src/investigation/orchestration/lease-runner.js";
import type {
  InvestigationRepository,
  InvestigationRunResult,
} from "../src/investigation/ports/index.js";
import { investigationFixture } from "./fixtures/investigation.js";
const options = { leaseMs: 3000, heartbeatEveryMs: 10, operationTimeoutMs: 30 };
function fixture() {
  const { claim, result } = investigationFixture();
  const controller = new AbortController();
  const published: InvestigationRunResult[] = [];
  const repository: Pick<InvestigationRepository, "heartbeat" | "publish"> = {
    heartbeat: async (received, leaseMs) => {
      assert.equal(received.claimToken, claim.claimToken);
      assert.equal(leaseMs, options.leaseMs);
      return { leaseExpiresAt: "2026-10-01T01:02:00.000Z" };
    },
    publish: async (received, value) => {
      assert.equal(received.id, claim.id);
      published.push(value);
      return true;
    },
  };
  const execute: InvestigationExecution = async (received, signal) => {
    assert.equal(received.leaseExpiresAt, "2026-10-01T01:02:00.000Z");
    assert.equal(signal.aborted, false);
    return result;
  };
  return {
    claim,
    result,
    controller,
    published,
    repository,
    execute,
    run: (engine = execute) =>
      executeInvestigationClaim(
        claim,
        repository,
        engine,
        controller.signal,
        options,
      ),
  };
}
test("live claims are renewed before execution and publish one result", async () => {
  const f = fixture();
  const outcome = await f.run();
  assert.equal(outcome.state, "published");
  assert.deepEqual(outcome.result, f.result);
  assert.deepEqual(f.published, [f.result]);
});
test("expired or malformed initial renewals cannot publish", async () => {
  for (const value of [undefined, { leaseExpiresAt: "invalid" }]) {
    const f = fixture();
    f.repository.heartbeat = async () => value;
    const outcome = await f.run();
    assert.equal(outcome.state, "lease_lost");
    assert.equal(outcome.result, null);
    assert.deepEqual(f.published, []);
  }
});
test("pre-cancelled runtime shutdown leaves the job untouched and reclaimable", async () => {
  const f = fixture();
  f.controller.abort();
  assert.equal((await f.run()).state, "cancelled");
  assert.deepEqual(f.published, []);
});
test("lease loss aborts noncooperative execution and refuses publication", async () => {
  const f = fixture();
  const renew = f.repository.heartbeat;
  let renewed = false;
  f.repository.heartbeat = async (claim, ms) => {
    if (renewed) return undefined;
    renewed = true;
    return renew(claim, ms);
  };
  let aborted = false;
  const outcome = await f.run(async (_claim, signal) => {
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
      },
      { once: true },
    );
    return new Promise(() => {});
  });
  assert.equal(outcome.state, "lease_lost");
  assert.equal(outcome.result, null);
  assert.equal(aborted, true);
  assert.deepEqual(f.published, []);
});
test("hanging heartbeat calls cannot hold the engine forever", async () => {
  const f = fixture();
  const renew = f.repository.heartbeat;
  let renewed = false;
  f.repository.heartbeat = (claim, ms) => {
    if (renewed) return new Promise(() => {});
    renewed = true;
    return renew(claim, ms);
  };
  const started = performance.now();
  const outcome = await f.run(() => new Promise(() => {}));
  assert.equal(outcome.state, "lease_lost");
  assert.deepEqual(f.published, []);
  assert.ok(performance.now() - started < 2000);
});
test("runtime shutdown during execution does not persist terminal cancellation", async () => {
  const f = fixture();
  let aborted = false;
  const outcome = await f.run(async (_claim, signal) => {
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
      },
      { once: true },
    );
    f.controller.abort();
    return new Promise(() => {});
  });
  assert.equal(outcome.state, "cancelled");
  assert.equal(aborted, true);
  assert.deepEqual(f.published, []);
});
test("execution exceptions or out-of-scope results cannot be published", async () => {
  const f = fixture();
  const outcome = await f.run(async () => {
    throw new Error("do not disclose secret");
  });
  assert.equal(outcome.state, "execution_failed");
  assert.equal(outcome.result, null);
  assert.deepEqual(f.published, []);
  assert.doesNotMatch(JSON.stringify(outcome), /disclose secret/);
  const g = fixture();
  g.result.report.id = "other";
  assert.equal((await g.run()).state, "execution_failed");
  assert.deepEqual(g.published, []);
});
test("a stale publication fence returns lease loss", async () => {
  const f = fixture();
  f.repository.publish = async () => false;
  assert.equal((await f.run()).state, "lease_lost");
});
test("lost publication responses are explicitly uncertain and never automatically retried", async () => {
  for (const mode of ["throw", "hang"]) {
    const f = fixture();
    f.repository.publish = async (_claim, value) => {
      f.published.push(value);
      if (mode === "throw") throw new Error("transport secret");
      return new Promise(() => {});
    };
    const outcome = await f.run();
    assert.equal(outcome.state, "publication_unknown");
    assert.deepEqual(f.published, [f.result]);
    assert.doesNotMatch(JSON.stringify(outcome), /transport secret/);
  }
});
test("partial engine results remain partial after a fenced publication", async () => {
  const f = fixture();
  Object.assign(f.result.report, {
    status: "partial",
    reason: "budget_exhausted",
  });
  const outcome = await f.run();
  assert.equal(outcome.state, "published");
  assert.equal(outcome.result?.report.status, "partial");
  assert.equal(outcome.result?.report.reason, "budget_exhausted");
});
test("claim and output snapshots cannot be changed by host ports after capture", async () => {
  const f = fixture();
  const renew = f.repository.heartbeat;
  f.repository.heartbeat = async (claim, ms) => {
    Object.assign(f.claim, { runtimeId: "changed" });
    Object.assign(claim, { runtimeId: "mutated-port-input" });
    return renew(claim, ms);
  };
  let published: InvestigationRunResult | null = null;
  f.repository.publish = async (claim, result) => {
    assert.equal(claim.runtimeId, "worker_a");
    published = result;
    f.result.report.summary = "changed-after-validation";
    return true;
  };
  const outcome = await f.run();
  assert.equal(outcome.state, "published");
  assert.ok(published);
  assert.notEqual(outcome.result?.report.summary, f.result.report.summary);
});
test("unsafe renewal settings are rejected before touching durable work", async () => {
  for (const invalid of [
    { ...options, heartbeatEveryMs: 3000 },
    { ...options, operationTimeoutMs: 2000 },
    { ...options, leaseMs: 0 },
    { ...options, heartbeatEveryMs: 0 },
    { ...options, extra: true },
  ]) {
    const f = fixture();
    await assert.rejects(
      executeInvestigationClaim(
        f.claim,
        f.repository,
        f.execute,
        f.controller.signal,
        invalid,
      ),
    );
    assert.deepEqual(f.published, []);
  }
});
