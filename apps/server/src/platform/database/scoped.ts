import {
  escapeLiteral,
  type Pool,
  type PoolClient,
  type QueryResult,
} from "pg";
import {
  assertEscalatorCompatibility,
  workspaceIdSchema,
  type AdapterCompatibility,
} from "@bitsentry-escalator/features/contracts";
/** Host-owned declaration, reviewed whenever an adapter/schema contract changes. */
export const standaloneAdapterCompatibility: AdapterCompatibility =
  Object.freeze({
    contractVersion: 1,
    minimumSchemaVersion: 1,
    maximumSchemaVersion: 1,
  });

type Duration = `${number}ms` | `${number}s`;
export interface ScopeOptions {
  statementTimeout?: Duration;
  lockTimeout?: Duration | null;
  readOnly?: boolean;
  clearDeploymentToken?: boolean;
  compatibility?: "share" | "read" | "none";
}
export const boundedScope: ScopeOptions = { statementTimeout: "5s" };
export const deploymentScope: ScopeOptions = {
  statementTimeout: "5s",
  clearDeploymentToken: true,
};
const duration = (value: Duration) => {
  if (!/^[1-9]\d{0,5}m?s$/.test(value)) throw new Error("Invalid timeout");
  return escapeLiteral(value);
};
/** One round trip opens the transaction, applies its limits, scopes RLS and takes the compatibility fence. */
function setupStatements(workspaceId: string, options: ScopeOptions) {
  if (workspaceId !== "") workspaceIdSchema.parse(workspaceId);
  const compatibility = options.compatibility ?? "share";
  if (compatibility === "share" && options.readOnly)
    throw new Error("Compatibility fence needs a writable transaction");
  const lock = options.lockTimeout === undefined ? "1s" : options.lockTimeout;
  const select = [
    `set_config('app.workspace_id', ${escapeLiteral(workspaceId)}, true) AS workspace`,
    ...(options.clearDeploymentToken
      ? ["set_config('app.deployment_token_hash', '', true) AS deployment"]
      : []),
    "transaction_timestamp() AS now",
    ...(compatibility === "none"
      ? []
      : [
          `schema_version AS "schemaVersion"`,
          `minimum_contract_version AS "minimumContractVersion"`,
          `maximum_contract_version AS "maximumContractVersion"`,
        ]),
  ].join(", ");
  const from = {
    share: " FROM escalator_compatibility WHERE id=1 FOR SHARE",
    read: " FROM escalator_compatibility WHERE id=1",
    none: "",
  }[compatibility];
  const statements = [
    options.readOnly ? "BEGIN READ ONLY" : "BEGIN",
    ...(lock ? [`SET LOCAL lock_timeout = ${duration(lock)}`] : []),
    ...(options.statementTimeout
      ? [`SET LOCAL statement_timeout = ${duration(options.statementTimeout)}`]
      : []),
    `SELECT ${select}${from}`,
  ];
  return { statements, compatibility };
}
export async function beginScoped(
  db: Pick<PoolClient, "query">,
  workspaceId: string,
  options: ScopeOptions = {},
): Promise<Date> {
  return runSetup(db, setupStatements(workspaceId, options));
}
async function runSetup(
  db: Pick<PoolClient, "query">,
  { statements, compatibility }: ReturnType<typeof setupStatements>,
): Promise<Date> {
  const results = (await db.query(statements.join("; "))) as unknown as
    QueryResult | QueryResult[];
  if (!Array.isArray(results) || results.length !== statements.length)
    throw new Error("Unexpected transaction setup result");
  const { rows } = results[statements.length - 1];
  const row = rows.length === 1 ? rows[0] : undefined;
  if (compatibility !== "none")
    assertEscalatorCompatibility(
      row && {
        schemaVersion: row.schemaVersion,
        minimumContractVersion: row.minimumContractVersion,
        maximumContractVersion: row.maximumContractVersion,
      },
      standaloneAdapterCompatibility,
    );
  const now: unknown = row?.now;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new Error("Invalid database timestamp");
  return now;
}
/** Roll back on failure; a connection whose rollback failed is destroyed, never reused. */
export async function rollbackOrDestroy(
  client: Pick<PoolClient, "query">,
): Promise<boolean> {
  try {
    await client.query("ROLLBACK");
    return false;
  } catch {
    return true;
  }
}
export async function scopedTransaction<T>(
  pool: Pick<Pool, "connect">,
  workspaceId: string,
  options: ScopeOptions,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const setup = setupStatements(workspaceId, options);
  const client = await pool.connect();
  let destroy = false;
  try {
    await runSetup(client, setup);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    destroy = await rollbackOrDestroy(client);
    throw error;
  } finally {
    client.release(destroy);
  }
}
