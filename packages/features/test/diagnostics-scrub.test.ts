import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { scrubError } from "../src/application/diagnostics/scrub.js";

const root = "/srv/escalator";
const secrets = [
  "hunter2",
  "alice@example.com",
  "secret",
  "/home/alice",
  "db.internal",
  "10.0.0.7",
  "tok_live",
];
function assertClean(value: unknown) {
  const text = JSON.stringify(value);
  for (const planted of secrets)
    assert.equal(text.includes(planted), false, planted);
}
function withStack(error: Error, frames: string[]) {
  const header = error.message ? `${error.name}: ${error.message}` : error.name;
  Object.defineProperty(error, "stack", {
    value: [header, ...frames].join("\n"),
  });
  return error;
}

test("message lines that look like frames never become frames", () => {
  const error = new Error(
    "hunter2\n    at secret (/srv/escalator/apps/x.js:1:1)\n    at /srv/escalator/apps/tok_live.js:2:2",
  );
  const scrubbed = scrubError(error, root);
  assert.equal(scrubbed.name, "Error");
  assert.notEqual(
    scrubbed.frames?.some((frame) => frame.function === "secret"),
    true,
  );
  assertClean(scrubbed);
});

test("only frames under the app root, node_modules or node builtins survive", () => {
  const error = withStack(new Error("alice@example.com"), [
    "    at PageDelivery.send (/srv/escalator/apps/server/dist/send.js:10:5)",
    "    at async Promise.all (index 0)",
    "    at Client.query (/srv/escalator/node_modules/.pnpm/pg@8.18.0/node_modules/pg/lib/client.js:20:7)",
    "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
    "    at helper (/home/alice/escalator/apps/server/x.js:1:1)",
    "    at /srv/escalator/scripts/db.internal.js:1:1",
    "    at eval (eval at run (/srv/escalator/apps/a.js:1:1), <anonymous>:1:1)",
    "    at load (file:///srv/escalator/apps/b.js:1:1)",
    "    at new Client (/srv/escalator/apps/c.js:1:1)",
    "    at Object.<anonymous> [as tok_live] (/srv/escalator/apps/d.js:1:1)",
    "    at <anonymous>",
    "    at weird (/srv/escalator/apps/e f.js:1:1)",
    "    at up (/srv/escalator/apps/../../home/alice/x.js:1:1)",
  ]);
  assert.deepEqual(scrubError(error, root).frames, [
    {
      function: "PageDelivery.send",
      file: "apps/server/dist/send.js",
      line: 10,
      column: 5,
    },
    {
      function: "Client.query",
      file: "node_modules/pg/lib/client.js",
      line: 20,
      column: 7,
    },
    {
      function: "process.processTicksAndRejections",
      file: "node:internal/process/task_queues",
      line: 95,
      column: 5,
    },
  ]);
  assertClean(scrubError(error, root));
});

test("a stack that does not start with the expected header keeps no frames", () => {
  const error = new Error("hunter2");
  Object.defineProperty(error, "stack", {
    value: "Something else\n    at run (/srv/escalator/apps/a.js:1:1)",
  });
  assert.equal(scrubError(error, root).frames, undefined);
});

test("frames are capped at eight", () => {
  const error = withStack(
    new Error("x"),
    Array.from(
      { length: 20 },
      (_, index) =>
        `    at f${index} (/srv/escalator/apps/a.js:${index + 1}:1)`,
    ),
  );
  assert.equal(scrubError(error, root).frames?.length, 8);
});

test("names with spaces and unsafe codes fall back to safe values", () => {
  const error = Object.assign(new Error("hunter2"), {
    name: "secret value hunter2",
    code: "alice@example.com",
  });
  const scrubbed = scrubError(error, root);
  assert.equal(scrubbed.name, "Error");
  assert.equal(scrubbed.code, undefined);
  assertClean(scrubbed);
});

test("throwing getters and hostile proxies never throw out of the scrubber", () => {
  const getter = new Error("hunter2");
  for (const key of ["name", "code", "stack", "cause", "message"])
    Object.defineProperty(getter, key, {
      get() {
        throw new Error("tok_live");
      },
    });
  assert.deepEqual(scrubError(getter, root), { name: "Error" });
  const proxy = new Proxy(new Error("hunter2"), {
    get() {
      throw new Error("secret");
    },
    getPrototypeOf() {
      throw new Error("secret");
    },
  });
  assert.deepEqual(scrubError(proxy, root), { name: "NonError" });
  const lying = new Proxy(new TypeError("hunter2"), {
    get(target, key) {
      if (key === "name") return "TypeError";
      throw new Error("secret");
    },
  });
  assert.deepEqual(scrubError(lying, root), { name: "TypeError" });
});

test("thrown non-errors are never stringified", () => {
  for (const value of [
    "secret hunter2",
    42,
    null,
    undefined,
    { password: "hunter2" },
    Symbol("tok_live"),
  ])
    assert.deepEqual(scrubError(value, root), { name: "NonError" });
});

test("database errors keep their code but never detail, hint, where or query text", () => {
  const error = Object.assign(
    new Error('duplicate key value "alice@example.com"'),
    {
      code: "23505",
      detail: "Key (email)=(alice@example.com) already exists.",
      hint: "hunter2",
      where: "db.internal",
      query: "SELECT secret",
    },
  );
  const scrubbed = scrubError(error, root);
  assert.equal(scrubbed.code, "23505");
  assertClean(scrubbed);
});

test("zod errors keep only their name", () => {
  const result = z
    .strictObject({ email: z.number() })
    .safeParse({ email: "alice@example.com" });
  assert.equal(result.success, false);
  const scrubbed = scrubError(result.error, root);
  assert.equal(scrubbed.name, "ZodError");
  assertClean(scrubbed);
});

test("causes and aggregate members keep only name and code", () => {
  const fetchFailure = new TypeError("fetch failed", {
    cause: Object.assign(
      new Error("connect ECONNREFUSED 10.0.0.7:443 db.internal"),
      {
        code: "ECONNREFUSED",
      },
    ),
  });
  assert.deepEqual(scrubError(fetchFailure, root).causes, [
    { name: "Error", code: "ECONNREFUSED" },
  ]);
  assertClean(scrubError(fetchFailure, root));
  const aggregate = new AggregateError(
    [
      new RangeError("hunter2"),
      "tok_live",
      new Error("x"),
      new Error("fourth"),
    ],
    "alice@example.com",
  );
  assert.deepEqual(scrubError(aggregate, root).causes, [
    { name: "RangeError" },
    { name: "NonError" },
    { name: "Error" },
  ]);
  const deep = new Error("a", {
    cause: new Error("b", {
      cause: new Error("c", { cause: new Error("d", { cause: "secret" }) }),
    }),
  });
  assert.equal(scrubError(deep, root).causes?.length, 3);
  assertClean(scrubError(deep, root));
});

test("node_modules frames that climb out or use file URLs are dropped", () => {
  const error = withStack(new Error("x"), [
    "    at fn (/tmp/node_modules/pkg/../../home/alice/secret.js:1:1)",
    "    at fn (file:///home/alice/node_modules/pg/lib/client.js:1:1)",
  ]);
  const scrubbed = scrubError(error, root);
  assert.equal(scrubbed.frames, undefined);
  assertClean(scrubbed);
  assert.equal(JSON.stringify(scrubbed).includes("alice"), false);
});
