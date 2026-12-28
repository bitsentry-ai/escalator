import { opaqueIdSchema } from "../../contracts/identity.js";
import { required } from "../ports/tx-helpers.js";
import type { SignalTransaction } from "../signals/ports.js";
interface MonitorRecord {
  id: string;
  sourceId: string;
  serviceId: string;
  environmentId: string;
  createdAt: string;
  version: number;
}
interface MonitorStore<T> {
  get(id: string, lock?: boolean): Promise<T | undefined>;
}
export async function lockMonitor<T extends MonitorRecord>(
  store: MonitorStore<T>,
  sources: SignalTransaction["sources"],
  locked: Map<string, T>,
  id: string,
): Promise<T | undefined> {
  const value = await store.get(opaqueIdSchema.parse(id), true);
  if (!value) return undefined;
  required(await sources.get(value.sourceId));
  locked.set(id, value);
  return value;
}
/**
 * Locks the row that `value` replaces. A version conflict is `matches: false`; a first write
 * matches with no current row.
 */
export async function lockReplacedMonitor<T extends MonitorRecord>(
  store: MonitorStore<T>,
  value: T,
  expected: number | null,
  identityChange: () => Error,
): Promise<{ matches: boolean; current: T | undefined }> {
  const current = await store.get(value.id, true);
  if ((current?.version ?? null) !== expected)
    return { matches: false, current };
  if (
    current &&
    (["sourceId", "serviceId", "environmentId", "createdAt"] as const).some(
      (key) => value[key] !== current[key],
    )
  )
    throw identityChange();
  return { matches: true, current };
}
