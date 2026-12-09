import type { Pool } from "pg";
import type { ReportSharingStore } from "@bitsentry-escalator/features/application";
import { acquire } from "../health/postgres-health.reader.js";

const dueAgo = "now() - interval '24 hours'";
/** One short statement per checkout; the connection is released before anything is sent. */
export class PostgresReportSharingStore implements ReportSharingStore {
  constructor(private readonly pool: Pool) {}
  async installId(signal: AbortSignal): Promise<string | null> {
    const rows = await this.run(
      "SELECT install_id FROM escalator_report_sharing WHERE id=1",
      signal,
    );
    return rows[0]?.install_id ?? null;
  }
  async arm(signal: AbortSignal): Promise<void> {
    await this.run(
      "UPDATE escalator_report_sharing SET armed_at=now() WHERE id=1 AND armed_at IS NULL",
      signal,
    );
  }
  async claim(signal: AbortSignal): Promise<string | null> {
    const rows = await this.run(
      `UPDATE escalator_report_sharing SET last_sent_at=now()
        WHERE id=1 AND armed_at <= ${dueAgo}
          AND (last_sent_at IS NULL OR last_sent_at <= ${dueAgo})
        RETURNING install_id`,
      signal,
    );
    return rows[0]?.install_id ?? null;
  }
  private async run(
    sql: string,
    signal: AbortSignal,
  ): Promise<{ install_id: string }[]> {
    const checkout = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    const client = await acquire(
      Promise.resolve().then(() => {
        checkout.throwIfAborted();
        return this.pool.connect();
      }),
      checkout,
    );
    let failed = false;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '1500ms'");
      await client.query("SET LOCAL lock_timeout = '500ms'");
      const { rows } = await client.query<{ install_id: string }>(sql);
      await client.query("COMMIT");
      return rows;
    } catch (error) {
      failed = true;
      throw new Error("Report sharing state unavailable", { cause: error });
    } finally {
      client.release(failed);
    }
  }
}
