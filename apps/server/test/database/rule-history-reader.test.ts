import test from "node:test";
import assert from "node:assert/strict";
import { ruleHistorySql } from "../../src/platform/database/rule-history-sql.js";
import { ruleReplayCaptureSql } from "../../src/platform/database/rule-replay-capture-sql.js";
import { mixedParameterCasts } from "./parameter-casts.js";
test("history SQL gives every bound parameter a single type", () => {
  for (const kind of ["probe", "metric", "signal"] as const)
    assert.deepEqual(mixedParameterCasts(ruleHistorySql(kind)), [], kind);
});
test("replay capture SQL keeps the history parameter types", () => {
  for (const kind of ["probe", "metric", "signal"] as const)
    assert.deepEqual(mixedParameterCasts(ruleReplayCaptureSql(kind)), [], kind);
});
