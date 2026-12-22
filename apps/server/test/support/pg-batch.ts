/** Answers a batched transaction setup the way node-pg does: one result per statement. */
export function batchReply<T>(
  sql: string,
  reply: () => T,
  setup: Record<string, unknown> = {},
): T | { rows: Record<string, unknown>[] }[] {
  if (!sql.startsWith("BEGIN") || !sql.includes("; ")) return reply();
  const statements = sql.split("; ");
  return statements.map((_, index) => ({
    rows:
      index === statements.length - 1
        ? [
            {
              now: new Date("2026-10-07T00:00:00Z"),
              schemaVersion: 1,
              minimumContractVersion: 1,
              maximumContractVersion: 1,
              ...setup,
            },
          ]
        : [],
  }));
}
