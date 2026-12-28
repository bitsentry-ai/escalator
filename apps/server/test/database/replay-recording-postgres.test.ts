import { resolve } from "node:path";
import {
  replayCoverageConformance,
  type CoverageFixture,
} from "@escalator-test/replay-coverage";
import { PostgresReplayCoverageRepository } from "../../src/platform/database/repositories.js";
import { replayRecordingConformance } from "@escalator-test/replay-recording";
import { readMigrations } from "../../src/platform/database/migrate.js";
import { PostgresProbeRepository } from "../../src/platform/database/repositories.js";
import { PostgresMetricsRepository } from "../../src/platform/database/repositories.js";
import {
  postgresFixture,
  postgresTestOptions,
  scopedQuery,
} from "./postgres-fixture.js";
const create = async (recording: boolean): Promise<CoverageFixture> => {
  const all = await readMigrations(resolve("migrations"));
  const prior = all.filter((item) => item.name < "0011_replay_recording.sql");
  const f = await postgresFixture(recording ? all : prior);
  return {
    coverage: new PostgresReplayCoverageRepository(f.app),
    probes: new PostgresProbeRepository(f.app),
    metrics: new PostgresMetricsRepository(f.app),
    query: scopedQuery(f.app),
    upgrade: () => f.upgrade(all),
    dispose: () => f.dispose(),
  };
};
replayRecordingConformance(
  "standalone PostgreSQL replay recording",
  create,
  postgresTestOptions,
);
replayCoverageConformance(
  "standalone PostgreSQL replay coverage",
  create,
  postgresTestOptions,
);
