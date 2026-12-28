import { readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

if (
  JSON.parse(readFileSync("package.json", "utf8")).name !==
  "@bitsentry-escalator/server"
) {
  throw new Error("Run this harness through the standalone server test script");
}
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}
const features = path.resolve("../../packages/features/test");
// Reuse test fixtures only. Production hosts still import compiled exports.
const testAliases = Object.fromEntries(
  [
    ...[
      "configuration",
      "coverage",
      "deployments",
      "detection",
      "foundation",
      "health",
      "heartbeats",
      "incidents",
      "investigation-reports",
      "investigations",
      "metrics",
      "paging",
      "probes",
      "replay-coverage",
      "replay-recording",
      "retention-accounting",
      "retention-maintenance",
      "retention-pruning",
      "rule-catalog",
      "rule-labels",
      "secrets",
      "signals",
      "stuck",
      "watch-runtime",
      "work",
    ].map((name) => [name, `conformance/${name}.ts`]),
    ["rule-label-seed", "fixtures/rule-label-seed.ts"],
    ["investigation-fixture", "fixtures/investigation.ts"],
    ["paging-scenarios", "scenarios/paging/scenarios.ts"],
  ].map(([name, file]) => [
    `@escalator-test/${name}`,
    path.join(features, file),
  ]),
);
const entries = walk("test").filter((file) => file.endsWith(".test.ts"));
if (!entries.length) throw new Error("No standalone server tests found");
rmSync(".test-dist", { recursive: true, force: true });
await build({
  entryPoints: entries,
  outdir: ".test-dist",
  outbase: "test",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  alias: testAliases,
});
const result = spawnSync(
  process.execPath,
  [
    "--test",
    ...entries.map((file) =>
      path
        .join(".test-dist", path.relative("test", file))
        .replace(/\.ts$/, ".cjs"),
    ),
  ],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
