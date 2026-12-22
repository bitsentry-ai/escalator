import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalAuthService,
  type AuthAccounts,
  type AccountSecurity,
  type PasswordWork,
} from "../../src/platform/auth/auth.service.js";
import {
  AuthenticationError,
  tokenDigest,
} from "../../src/platform/auth/credentials.js";
import type {
  AccountRecord,
  Registration,
} from "../../src/platform/auth/auth.repository.js";
function fixture() {
  const account: AccountRecord = {
    id: "owner",
    login: "owner",
    passwordHash: "hash",
    enabled: true,
    authVersion: 1,
    role: "administrator",
    displayName: "Owner",
    timeZone: "UTC",
    totpSecretId: null,
    totpPendingSecretId: null,
    totpPendingExpiresAt: null,
    totpLastStep: null,
  };
  const stored: {
    registration?: Registration;
    invitation?: { digest: string; role: string; expiresAt: number };
    recovery?: { digest: string; passwordHash: string };
  } = {};
  let visible = true;
  const accounts: AuthAccounts = {
    async findByLogin() {
      return visible ? { ...account } : undefined;
    },
    async findById() {
      return visible ? { ...account } : undefined;
    },
    async register(input) {
      stored.registration = input;
      return "owner";
    },
    async invite(_proof, digest, role, expiresAt) {
      stored.invitation = { digest, role, expiresAt: expiresAt.getTime() };
      return "invitation";
    },
    async takeRateSlot() {
      return true;
    },
  };
  const security: AccountSecurity = {
    async authenticate(proof, factor) {
      if (
        proof.authVersion !== account.authVersion ||
        (factor !== undefined && factor !== "123456")
      )
        throw new AuthenticationError();
      return proof;
    },
    async beginTotp() {
      return { uri: "otpauth://fixture" };
    },
    async enableTotp(proof, token) {
      if (token !== "123456") throw new AuthenticationError();
      return {
        proof: { ...proof, authVersion: 2 },
        recoveryCodes: ["one-use"],
      };
    },
    async disableTotp(proof, factor) {
      if (factor !== "recovery-code") throw new AuthenticationError();
      return { ...proof, authVersion: 2 };
    },
    async recover(digest, passwordHash) {
      stored.recovery = { digest, passwordHash };
    },
  };
  const passwords: PasswordWork = {
    async create() {
      return "new-hash";
    },
    async matches(_hash, password) {
      return password === "correct";
    },
  };
  const service = new LocalAuthService(
    accounts,
    security,
    passwords,
    "dummy-hash",
    () => 1000,
  );
  return {
    account,
    stored,
    accounts,
    passwords,
    service,
    hide() {
      visible = false;
    },
  };
}
const proof = { accountId: "owner", authVersion: 1 };
test("login normalizes identity and requires the password and the second factor", async () => {
  const f = fixture();
  const input = { login: " OWNER ", password: "correct", factor: "123456" };
  assert.deepEqual(await f.service.login("127.0.0.1", input), proof);
  for (const wrong of [{ password: "wrong" }, { factor: "654321" }])
    await assert.rejects(f.service.login("127.0.0.1", { ...input, ...wrong }), {
      code: "authentication_failed",
    });
});
test("unknown accounts are refused and fail like known ones when password work fails", async () => {
  const f = fixture();
  const attempt = () =>
    f.service.login("local", { login: "owner", password: "correct" });
  f.hide();
  await assert.rejects(attempt(), { code: "authentication_failed" });
  f.passwords.matches = async () => {
    throw new Error("password work unavailable");
  };
  await assert.rejects(attempt(), /password work unavailable/);
});
test("repeated guesses against one account or from one address block even the correct password", async () => {
  const guesses = [
    (index: number) => ({ ip: `10.0.0.${index}`, login: "owner" }),
    (index: number) => ({ ip: "10.0.0.99", login: `user${index}` }),
  ];
  for (const guess of guesses) {
    const f = fixture();
    const used = new Map<string, number>();
    f.accounts.takeRateSlot = async (digest, maximum) => {
      const taken = (used.get(digest) ?? 0) + 1;
      used.set(digest, taken);
      return taken <= maximum;
    };
    for (let index = 0; index < 30; index++) {
      const { ip, login } = guess(index);
      await assert.rejects(f.service.login(ip, { login, password: "wrong" }), {
        code: "authentication_failed",
      });
    }
    const { ip, login } = guess(30);
    await assert.rejects(f.service.login(ip, { login, password: "correct" }), {
      code: "authentication_failed",
    });
  }
});
test("password verification races cannot bypass the persisted account version", async () => {
  const f = fixture();
  f.passwords.matches = async () => {
    f.account.authVersion++;
    return true;
  };
  await assert.rejects(
    f.service.login("local", { login: "owner", password: "correct" }),
    { code: "authentication_failed" },
  );
  await assert.rejects(f.service.current(proof), {
    code: "authentication_failed",
  });
});
test("registration stores only hashed passwords and tokens", async () => {
  const f = fixture();
  await f.service.register("local", {
    token: "invitation",
    login: "reader",
    password: "long password",
    displayName: "Reader",
    timeZone: "UTC",
  });
  assert.deepEqual(f.stored.registration, {
    tokenDigest: tokenDigest("invitation"),
    login: "reader",
    passwordHash: "new-hash",
    displayName: "Reader",
    timeZone: "UTC",
  });
});
test("invitations require a current administrator and return only the raw one-use token", async () => {
  const f = fixture();
  const raw = await f.service.invite("local", proof, "viewer");
  assert.match(raw, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(f.stored.invitation, {
    digest: tokenDigest(raw),
    role: "viewer",
    expiresAt: 86401000,
  });
  f.account.role = "viewer";
  await assert.rejects(f.service.invite("local", proof, "administrator"), {
    code: "authentication_failed",
  });
});
test("MFA changes require current session and password; confirmation returns recovery codes once", async () => {
  const f = fixture();
  await assert.rejects(f.service.beginTotp("local", proof, "wrong"), {
    code: "authentication_failed",
  });
  assert.deepEqual(await f.service.beginTotp("local", proof, "correct"), {
    uri: "otpauth://fixture",
  });
  assert.deepEqual(await f.service.enableTotp("local", proof, "123456"), {
    proof: { ...proof, authVersion: 2 },
    recoveryCodes: ["one-use"],
  });
  await assert.rejects(
    f.service.disableTotp("local", proof, "wrong", "recovery-code"),
    { code: "authentication_failed" },
  );
  assert.deepEqual(
    await f.service.disableTotp("local", proof, "correct", "recovery-code"),
    { ...proof, authVersion: 2 },
  );
  f.account.enabled = false;
  await assert.rejects(f.service.enableTotp("local", proof, "123456"), {
    code: "authentication_failed",
  });
});
test("operator recovery stores only hashed credentials", async () => {
  const f = fixture();
  await f.service.recover("local", "recovery-grant", "new password");
  assert.deepEqual(f.stored.recovery, {
    digest: tokenDigest("recovery-grant"),
    passwordHash: "new-hash",
  });
});

test("anonymous session initialization is refused over the limit or without an IP", async () => {
  const f = fixture();
  await f.service.initializeSession("local");
  f.accounts.takeRateSlot = async () => false;
  await assert.rejects(f.service.initializeSession("local"), {
    code: "authentication_failed",
  });
  await assert.rejects(f.service.initializeSession(""), {
    code: "authentication_failed",
  });
});
