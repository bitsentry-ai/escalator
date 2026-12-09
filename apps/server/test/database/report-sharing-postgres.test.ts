import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Pool } from "pg";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresReportSharingStore } from "../../src/platform/database/postgres-report-sharing.store.js";
import {
  postgresFixture,
  scopedTestUrl,
  testDatabaseConfigured,
} from "./postgres-fixture.js";

const options = testDatabaseConfigured()
  ? {}
  : {
      skip: "Not runtime-verified: configure ESCALATOR_TEST_DATABASE_URL and ESCALATOR_TEST_MIGRATION_DATABASE_URL on a disposable database",
    };
const signal = () => AbortSignal.timeout(5000);

test(
  "report sharing: one install row, arm and claim only, and one send a day",
  options,
  async () => {
    const fixture = await postgresFixture(
      await readMigrations(resolve("migrations")),
    );
    const schema = await fixture.app.query<{ schema: string }>(
      "SELECT current_schema() AS schema",
    );
    const migrator = new Pool({
      connectionString: scopedTestUrl(
        process.env.ESCALATOR_TEST_MIGRATION_DATABASE_URL ?? "",
        schema.rows[0].schema,
      ),
    });
    const age = (column: "armed_at" | "last_sent_at", hours: number | null) =>
      migrator.query(
        `UPDATE escalator_report_sharing SET ${column}=${hours === null ? "NULL" : `now() - interval '${hours} hours'`} WHERE id=1`,
      );
    try {
      const store = new PostgresReportSharingStore(fixture.app);
      const { rows } = await fixture.app.query<{ install_id: string }>(
        "SELECT install_id FROM escalator_report_sharing",
      );
      assert.equal(rows.length, 1);
      const installId = rows[0].install_id;
      assert.match(
        installId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      assert.equal(await store.installId(signal()), installId);
      for (const sql of [
        "INSERT INTO escalator_report_sharing (id) VALUES (1)",
        "DELETE FROM escalator_report_sharing WHERE id=1",
        "UPDATE escalator_report_sharing SET install_id=gen_random_uuid() WHERE id=1",
      ])
        await assert.rejects(fixture.app.query(sql), { code: "42501" }, sql);

      assert.equal(await store.claim(signal()), null);
      await store.arm(signal());
      const armed = await migrator.query(
        "SELECT armed_at FROM escalator_report_sharing",
      );
      assert.ok(armed.rows[0].armed_at instanceof Date);
      await store.arm(signal());
      assert.deepEqual(
        (await migrator.query("SELECT armed_at FROM escalator_report_sharing"))
          .rows,
        armed.rows,
      );
      assert.equal(await store.claim(signal()), null);
      await age("armed_at", 23);
      assert.equal(await store.claim(signal()), null);

      await age("armed_at", 25);
      const aged = await migrator.query(
        "SELECT armed_at FROM escalator_report_sharing",
      );
      await store.arm(signal());
      assert.deepEqual(
        (await migrator.query("SELECT armed_at FROM escalator_report_sharing"))
          .rows,
        aged.rows,
      );
      assert.equal(await store.claim(signal()), installId);
      assert.equal(await store.claim(signal()), null);
      await age("last_sent_at", 23);
      assert.equal(await store.claim(signal()), null);
      await age("last_sent_at", 25);
      assert.equal(await store.claim(signal()), installId);

      await age("last_sent_at", null);
      const winners = await Promise.all(
        Array.from({ length: 2 }, () => store.claim(signal())),
      );
      assert.deepEqual(
        winners.filter((winner) => winner !== null),
        [installId],
      );
    } finally {
      await migrator.end();
      await fixture.dispose();
    }
  },
);
