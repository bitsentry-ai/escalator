import { resolve } from "node:path";
import { retentionAccountingConformance } from "@escalator-test/retention-accounting";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresRetentionPolicyRepository } from "../../src/platform/database/repositories.js";
import { PostgresProbeRepository } from "../../src/platform/database/repositories.js";
import { PostgresMetricsRepository } from "../../src/platform/database/repositories.js";
import {
  postgresFixture,
  postgresTestOptions,
  scopedQuery,
} from "./postgres-fixture.js";
retentionAccountingConformance(
  "standalone PostgreSQL retention accounting",
  async (accounting) => {
    const all = await readMigrations(resolve("migrations"));
    const f = await postgresFixture(
      accounting
        ? all
        : all.filter((row) => row.name < "0012_retention_accounting.sql"),
      { replayAccountingDeletes: true },
    );
    return {
      policies: new PostgresRetentionPolicyRepository(f.app),
      probes: new PostgresProbeRepository(f.app),
      metrics: new PostgresMetricsRepository(f.app),
      query: scopedQuery(f.app),
      upgrade: () => f.upgrade(all),
      dispose: () => f.dispose(),
    };
  },
  postgresTestOptions,
);
