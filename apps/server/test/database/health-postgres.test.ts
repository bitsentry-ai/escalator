import { healthConformance } from "@escalator-test/health";
import { PostgresHealthReader } from "../../src/platform/health/postgres-health.reader.js";
import { PostgresWorkStore } from "../../src/platform/jobs/postgres-work.store.js";
import { migratedFixture, postgresTestOptions } from "./postgres-fixture.js";
healthConformance(
  "standalone operational health",
  async () => {
    const fixture = await migratedFixture();
    return {
      ...fixture,
      reader: new PostgresHealthReader(fixture.app),
      store: new PostgresWorkStore(fixture.app),
    };
  },
  postgresTestOptions,
);
