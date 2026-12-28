import { stuckConformance } from "@escalator-test/stuck";
import { PostgresDeploymentWatchRuntimeRepository } from "../../src/platform/database/repositories.js";
import { PostgresConfigurationRepository } from "../../src/platform/database/repositories.js";
import { PostgresWorkStore } from "../../src/platform/jobs/postgres-work.store.js";
import { migratedFixture, postgresTestOptions } from "./postgres-fixture.js";
stuckConformance(
  "standalone PostgreSQL deployment timeout",
  async () => {
    const database = await migratedFixture();
    return {
      repository: new PostgresDeploymentWatchRuntimeRepository(database.app),
      configuration: new PostgresConfigurationRepository(database.app),
      work: new PostgresWorkStore(database.app),
      dispose: () => database.dispose(),
    };
  },
  postgresTestOptions,
);
