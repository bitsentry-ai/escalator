import { retentionPruningConformance } from "@escalator-test/retention-pruning";
import { retentionFixture } from "./retention-postgres-fixture.js";
import { postgresTestOptions } from "./postgres-fixture.js";
retentionPruningConformance(
  "standalone PostgreSQL retention pruning",
  retentionFixture,
  postgresTestOptions,
);
