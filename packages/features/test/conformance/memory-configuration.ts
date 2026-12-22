import type { TransactionGuard } from "../../src/application/ports/transaction-guard.js";
import type { Clock, WorkspaceId } from "../../src/contracts/index.js";
import { configurationTransaction } from "../../src/application/configuration/transaction.js";
import type {
  ConfigurationRepository,
  ConfigurationTransaction,
  ConfigurationRecordMap,
  ConfigurationKind,
  ConfigurationRecordStore,
} from "../../src/application/configuration/ports.js";
import { PersistenceError } from "../../src/application/ports/persistence.js";
import { compareCodeUnits } from "../../src/contracts/ordering.js";
import { MemoryPagingRepository } from "./memory-paging.js";
/** The schedule or responder a child record belongs to. */
function parentOf(row: object): unknown {
  if ("scheduleId" in row) return row.scheduleId;
  if ("responderId" in row) return row.responderId;
  return undefined;
}
export class MemoryConfigurationRepository implements ConfigurationRepository {
  readonly paging: MemoryPagingRepository;
  constructor(
    clock: Clock = { now: () => new Date("2026-09-20T00:00:00.000Z") },
  ) {
    this.paging = new MemoryPagingRepository(clock);
  }
  transaction<T>(
    scope: WorkspaceId,
    work: (tx: ConfigurationTransaction) => Promise<T>,
  ): Promise<T> {
    return this.withExtensions(scope, (tx) => work(tx));
  }
  withExtensions<T>(
    scope: WorkspaceId,
    work: (
      tx: ConfigurationTransaction,
      extensions: Record<string, unknown>,
      guard: TransactionGuard,
    ) => Promise<T>,
  ): Promise<T> {
    return this.paging.withExtensions(scope, (base, extensions, guard) => {
      type Rows = Record<
        ConfigurationKind,
        ConfigurationRecordMap[ConfigurationKind][]
      >;
      const data = (extensions.configuration ?? {
        schedules: [],
        policies: [],
        contacts: [],
        availability: [],
        previews: [],
      }) as Rows;
      extensions.configuration = data;
      const rows = <K extends ConfigurationKind>(kind: K) =>
        data[kind].filter(
          (r) => r.workspaceId === scope,
        ) as ConfigurationRecordMap[K][];
      const store: ConfigurationRecordStore = {
        get: async (kind, id) =>
          structuredClone(rows(kind).find((r) => r.id === id)),
        list: async (kind, input, parent) => {
          const values = rows(kind)
            .filter((r) => !input.after || r.id > input.after)
            .filter((r) => parent === undefined || parentOf(r) === parent)
            .sort((a, b) => (a.id < b.id ? -1 : 1));
          return structuredClone({
            items: values.slice(0, input.limit),
            next:
              values.length > input.limit ? values[input.limit - 1].id : null,
          });
        },
        insert: async (kind, value) => {
          if (rows(kind).some((r) => r.id === value.id))
            throw new PersistenceError("already_exists");
          data[kind].push(structuredClone(value));
        },
        replace: async (kind, value) => {
          const index = data[kind].findIndex(
            (r) => r.workspaceId === scope && r.id === value.id,
          );
          if (index < 0) throw new PersistenceError("not_found");
          data[kind][index] = structuredClone(value);
        },
        routingContacts: async (id) =>
          structuredClone(
            rows("contacts")
              .filter((r) => r.responderId === id)
              .sort((a, b) => compareCodeUnits(a.id, b.id)),
          ),
        routingContactsFor: async (ids) => {
          const wanted = new Set(ids);
          const grouped = new Map<string, unknown[]>();
          const sorted = rows("contacts")
            .filter((r) => wanted.has(r.responderId))
            .sort(
              (a, b) =>
                compareCodeUnits(a.responderId, b.responderId) ||
                compareCodeUnits(a.id, b.id),
            );
          for (const row of sorted) {
            const list = grouped.get(row.responderId) ?? [];
            list.push(structuredClone(row));
            grouped.set(row.responderId, list);
          }
          return grouped;
        },
        contactCount: async (id) =>
          rows("contacts").filter((r) => r.responderId === id).length,
        secretExists: async (id, channel) =>
          id === "fixture-secret" && channel === "webhook",
      };
      return work(
        configurationTransaction(base, store, guard),
        extensions,
        guard,
      );
    });
  }
}
