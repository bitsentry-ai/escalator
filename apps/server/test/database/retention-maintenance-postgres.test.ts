import { retentionMaintenanceConformance } from "@escalator-test/retention-maintenance";
import { retentionFixture } from "./retention-postgres-fixture.js";
import { postgresTestOptions } from "./postgres-fixture.js";
retentionMaintenanceConformance(
  "standalone PostgreSQL retention maintenance",
  retentionFixture,
  postgresTestOptions,
);
