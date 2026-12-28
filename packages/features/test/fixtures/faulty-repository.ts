import type { FoundationTransaction } from "../../src/application/ports/persistence.js";
import type { ResponderId, WorkspaceId } from "../../src/contracts/index.js";
interface Repository {
  transaction: (scope: never, work: never) => Promise<unknown>;
}
type Work = (tx: FoundationTransaction) => Promise<unknown>;
/** The same repository, with some transaction ports replaced to inject a fault. */
function withPorts<R extends Repository>(
  repository: R,
  replace: (tx: FoundationTransaction) => Partial<FoundationTransaction>,
): R {
  const source = repository as {
    transaction(scope: WorkspaceId, work: Work): Promise<unknown>;
  };
  return Object.assign(Object.create(repository) as R, {
    transaction: (scope: WorkspaceId, work: Work) =>
      source.transaction(scope, (tx) => work({ ...tx, ...replace(tx) })),
  });
}
/** Every audit write fails, so the whole transaction must roll back. */
export const withFailingAudit = <R extends Repository>(
  repository: R,
  message = "audit unavailable",
): R =>
  withPorts(repository, (tx) => ({
    audit: {
      ...tx.audit,
      append: async () => {
        throw new Error(message);
      },
    },
  }));
/** One responder reads as disabled, as if access was revoked in the meantime. */
export const withDisabledResponder = <R extends Repository>(
  repository: R,
  responderId: ResponderId,
): R =>
  withPorts(repository, (tx) => ({
    responders: {
      ...tx.responders,
      get: async (id) => {
        const row = await tx.responders.get(id);
        return row?.id === responderId ? { ...row, enabled: false } : row;
      },
    },
  }));
