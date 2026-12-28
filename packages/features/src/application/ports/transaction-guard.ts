import {
  PersistenceError,
  type EntityRepository,
  type FoundationTransaction,
  type PageRequest,
} from "./persistence.js";
import { assertOpaquePage } from "./tx-helpers.js";
import type { WorkspaceId } from "../../contracts/index.js";

/** Adapters use the same fail-closed lifetime, including caught operation errors. */
export class TransactionGuard {
  private active = true;
  private failure: { cause: unknown } | undefined;

  constructor(
    private readonly normalize: (error: unknown) => unknown = (error) => error,
  ) {}

  assertCommittable(): void {
    if (!this.active) throw new PersistenceError("closed_transaction");
    if (this.failure) throw this.failure.cause;
  }

  async operation<T>(work: () => T | Promise<T>): Promise<T> {
    this.assertCommittable();
    try {
      return await work();
    } catch (error) {
      const cause = this.normalize(error);
      this.failure ??= { cause };
      throw cause;
    }
  }

  /** Rejects an invalid page request before the read reaches the store. */
  page<T>(input: PageRequest, read: () => Promise<T>): Promise<T> {
    return this.operation(() => {
      assertOpaquePage(input);
      return read();
    });
  }

  close(): void {
    this.active = false;
  }
}

/** Wrap every foundation operation without importing a host or database client. */
export function protectFoundationTransaction(
  raw: FoundationTransaction,
  guard: TransactionGuard,
): FoundationTransaction {
  const protect = <E extends { id: string; workspaceId: WorkspaceId }>(
    repo: EntityRepository<E>,
  ): EntityRepository<E> => {
    const getMany = repo.getMany;
    return {
      get: (id) => guard.operation(() => repo.get(id)),
      ...(getMany
        ? { getMany: (ids) => guard.operation(() => getMany(ids)) }
        : {}),
      list: (query) => guard.operation(() => repo.list(query)),
      insert: (value) => guard.operation(() => repo.insert(value)),
    };
  };
  return {
    work: {
      lockClaim: (lease) => guard.operation(() => raw.work.lockClaim(lease)),
      enqueue: (queue, intent) =>
        guard.operation(() => raw.work.enqueue(queue, intent)),
      cancel: (queue, ids) =>
        guard.operation(() => raw.work.cancel(queue, ids)),
    },
    workspaceId: raw.workspaceId,
    now: raw.now,
    workspace: {
      get: () => guard.operation(() => raw.workspace.get()),
      insert: (value) => guard.operation(() => raw.workspace.insert(value)),
    },
    services: protect(raw.services),
    environments: protect(raw.environments),
    responders: protect(raw.responders),
    audit: {
      append: (event) => guard.operation(() => raw.audit.append(event)),
      list: (query) => guard.operation(() => raw.audit.list(query)),
    },
  };
}
