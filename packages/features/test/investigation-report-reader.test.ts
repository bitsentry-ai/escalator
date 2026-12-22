import test from "node:test";
import assert from "node:assert/strict";
import { responderIdSchema, type Actor } from "../src/contracts/index.js";
import {
  InvestigationReports,
  InvestigationReportError,
  type InvestigationReportRepository,
} from "../src/application/investigation-report/reader.js";
import { investigationFixture } from "./fixtures/investigation.js";
function fixture() {
  const { claim } = investigationFixture();
  const actor: Actor = {
    workspaceId: claim.scope.workspaceId,
    responderId: responderIdSchema.parse("peer"),
    role: "viewer",
  };
  let snapshot: Awaited<ReturnType<InvestigationReportRepository["read"]>> = {
    scope: claim.scope,
    observedAt: "2026-10-01T01:01:00.000Z",
    row: null,
  };
  const repository: InvestigationReportRepository = {
    async read(value, id) {
      return value.workspaceId === actor.workspaceId &&
        value.responderId === actor.responderId &&
        id === claim.scope.incidentId
        ? snapshot
        : undefined;
    },
  };
  const reader = new InvestigationReports(
    repository,
    () => "integration_required",
  );
  return {
    actor,
    claim,
    reader,
    setSnapshot(value: typeof snapshot) {
      snapshot = value;
    },
  };
}
test("human reads use only the trusted workspace, responder and incident ID", async () => {
  const f = fixture();
  const view = await f.reader.read(f.actor, { id: f.claim.scope.incidentId });
  assert.equal(view.run, null);
  assert.equal(view.execution, "integration_required");
});
test("a missing incident or inactive responder is reported only as not found", async () => {
  const f = fixture();
  f.setSnapshot(undefined);
  await assert.rejects(
    f.reader.read(f.actor, { id: f.claim.scope.incidentId }),
    (error) =>
      error instanceof InvestigationReportError && error.code === "not_found",
  );
});
test("request payloads cannot select organization, source, model or worker credentials", async () => {
  const f = fixture();
  for (const key of [
    "workspaceId",
    "organizationId",
    "sourceId",
    "profileId",
    "claimToken",
    "secretId",
  ])
    await assert.rejects(
      f.reader.read(f.actor, { id: f.claim.scope.incidentId, [key]: "other" }),
    );
});
test("a repository response from another workspace or incident is refused", async () => {
  for (const key of ["workspaceId", "incidentId"]) {
    const f = fixture();
    f.setSnapshot({
      scope: { ...f.claim.scope, [key]: "other" },
      observedAt: "2026-10-01T01:01:00.000Z",
      row: null,
    });
    await assert.rejects(
      f.reader.read(f.actor, { id: f.claim.scope.incidentId }),
      (error) =>
        error instanceof InvestigationReportError &&
        error.code === "invalid_snapshot",
    );
  }
});
test("malformed storage is reported through a fixed error without echoing content", async () => {
  const f = fixture();
  f.setSnapshot({
    scope: f.claim.scope,
    observedAt: "2026-10-01T01:01:00.000Z",
    row: { password: "private-value" },
  });
  await assert.rejects(
    f.reader.read(f.actor, { id: f.claim.scope.incidentId }),
    (error) =>
      error instanceof InvestigationReportError &&
      error.message === "invalid_snapshot" &&
      !String(error).includes("private-value"),
  );
});
