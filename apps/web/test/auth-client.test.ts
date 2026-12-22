import test from "node:test";
import assert from "node:assert/strict";
import { LocalAuthClient } from "../src/auth/auth-client.js";
const csrf = "a".repeat(43);
const rotated = "b".repeat(43);
function response(data: unknown) {
  return new Response(JSON.stringify({ result: { data } }), { status: 200 });
}
test("auth transport acquires CSRF first and never puts credentials in URLs", async () => {
  const calls: { url: string; options: RequestInit | undefined }[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return String(url).endsWith("session")
      ? response({ csrf, user: null })
      : response({ csrf: rotated });
  };
  const client = new LocalAuthClient(fetcher);
  await client.login({
    login: "owner",
    password: "private-password",
    factor: "123456",
  });
  assert.deepEqual(
    calls.map((call) => call.url),
    ["/trpc/auth.session", "/trpc/auth.login"],
  );
  assert.equal(calls[1].options?.credentials, "same-origin");
  assert.equal(
    new Headers(calls[1].options?.headers).get("x-escalator-csrf"),
    csrf,
  );
  assert.equal(
    JSON.parse(String(calls[1].options?.body)).password,
    "private-password",
  );
  await client.invite("viewer");
  assert.equal(
    new Headers(calls[2].options?.headers).get("x-escalator-csrf"),
    rotated,
  );
});
test("failed mutations are not replayed automatically and the next attempt gets a fresh session", async () => {
  const received: string[] = [];
  const fetcher: typeof fetch = async (url) => {
    received.push(String(url));
    return String(url).endsWith("session")
      ? response({ csrf, user: null })
      : new Response("Forbidden", { status: 403 });
  };
  const client = new LocalAuthClient(fetcher);
  const attempt = ["/trpc/auth.session", "/trpc/auth.login"];
  await assert.rejects(client.login({ login: "owner", password: "password" }));
  assert.deepEqual(received, attempt);
  await assert.rejects(client.login({ login: "owner", password: "password" }));
  assert.deepEqual(received, [...attempt, ...attempt]);
});
test("logout discards the old CSRF token and internal error bodies stay private", async () => {
  const received: string[] = [];
  const fetcher: typeof fetch = async (url) => {
    received.push(String(url));
    if (String(url).endsWith("session")) return response({ csrf, user: null });
    if (String(url).endsWith("logout")) return response({ ok: true });
    return new Response("sensitive-server-error", { status: 500 });
  };
  const client = new LocalAuthClient(fetcher);
  await client.session();
  await client.logout();
  await assert.rejects(
    client.login({ login: "owner", password: "password" }),
    (error) => error instanceof Error && !error.message.includes("sensitive"),
  );
  assert.deepEqual(received, [
    "/trpc/auth.session",
    "/trpc/auth.logout",
    "/trpc/auth.session",
    "/trpc/auth.login",
  ]);
});
test("the default transport calls the browser fetch as a plain function", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async function (this: unknown) {
    if (this !== undefined && this !== globalThis)
      throw new TypeError("Illegal invocation");
    return response({ csrf, user: null });
  };
  try {
    assert.deepEqual(await new LocalAuthClient().session(), {
      csrf,
      user: null,
    });
  } finally {
    globalThis.fetch = original;
  }
});
test("a refused request reports its status, and an ended session is read again once", async () => {
  let status = 409;
  const received: string[] = [];
  const client = new LocalAuthClient(async (url) => {
    received.push(String(url));
    return String(url).endsWith("session") && status === 409
      ? response({ csrf, user: null })
      : new Response("private-body", { status });
  });
  client.onRefused = () => {
    void client.session().catch(() => undefined);
  };
  const refused = (httpStatus: number) => ({
    message: "Authentication request failed",
    data: { httpStatus },
  });
  await client.session();
  await assert.rejects(client.query("probes.get"), refused(409));
  status = 403;
  await assert.rejects(client.mutate("probes.update"), refused(403));
  status = 401;
  await assert.rejects(client.query("probes.get"), refused(401));
  assert.deepEqual(received, [
    "/trpc/auth.session",
    "/trpc/probes.get",
    "/trpc/probes.update",
    "/trpc/auth.session",
    "/trpc/probes.get",
  ]);
});
