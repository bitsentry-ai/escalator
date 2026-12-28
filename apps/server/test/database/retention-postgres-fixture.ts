import { resolve } from "node:path";
import type { RetentionMaintenanceFixture } from "@escalator-test/retention-maintenance";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresReplayPruneRepository } from "../../src/platform/database/retention-prune.repository.js";
import { PostgresDetectionRepository } from "../../src/platform/database/repositories.js";
import { PostgresProbeRepository } from "../../src/platform/database/repositories.js";
import { PostgresMetricsRepository } from "../../src/platform/database/repositories.js";
import { postgresFixture, scopedQuery } from "./postgres-fixture.js";
import { PostgresRetentionMaintenanceRepository } from "../../src/platform/database/retention-maintenance.repository.js";
import { PostgresWorkStore } from "../../src/platform/jobs/postgres-work.store.js";
export async function retentionFixture(): Promise<RetentionMaintenanceFixture> {
  const all = await readMigrations(resolve("migrations"));
  const f = await postgresFixture(all, { replayPruningDeletes: true });
  return {
    maintenance: new PostgresRetentionMaintenanceRepository(f.app),
    work: new PostgresWorkStore(f.app),
    probes: new PostgresProbeRepository(f.app),
    metrics: new PostgresMetricsRepository(f.app),
    pruning: new PostgresReplayPruneRepository(f.app),
    detection: new PostgresDetectionRepository(f.app),
    query: scopedQuery(f.app),
    dispose: () => f.dispose(),
  };
}
