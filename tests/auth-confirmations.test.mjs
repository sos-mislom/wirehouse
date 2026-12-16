import { test } from "node:test";
import assert from "node:assert/strict";
import { createConfirmations } from "../apps/api/src/services/confirmations.js";
import { createAuthChallenges } from "../apps/api/src/services/auth-challenges.js";
import { sendSmsCode, smsEnabled } from "../apps/api/src/services/smsc.js";

const phone = "+79990000100";
const config = {
  jwtSecret: "in-memory-test-key",
  smsDailyLimit: 30,
  smscApiKey: "fixture",
  smscSender: "bytrix",
  smsKazakhstan: false,
  tenantOtpTtlMs: 300_000,
  tenantOtpMaxAttempts: 5,
  passwordResetTtlMs: 600_000,
  otpDeliveryChannels: ["telegram", "vk", "sms"],
  telegramBotToken: "fixture",
  vkGroupToken: "fixture",
  notificationChannels: ["email"],
};

function counters() {
  const calls = new Map();
  return {
    async authRateLimit(namespace, key, limit) {
      assert.match(key, /^[0-9a-f]{64}$/);
      const id = namespace + key;
      calls.set(id, (calls.get(id) ?? 0) + 1);
      return { allowed: calls.get(id) <= limit };
    },
  };
}

test("SMSC uses one HTTPS POST with no secret or code in URL and no duplicate on timeout", async () => {
  const requests = [];
  const args = {
    config,
    db: counters(),
    phone,
    code: "004251",
    request: async (url, opts) => {
      requests.push({ url, opts });
      return Response.json({ id: 123, cnt: 1 });
    },
  };
  assert.equal(await sendSmsCode(args), true);
  const { url, opts } = requests[0];
  assert.equal(url, "https://smsc.ru/sys/send.php");
  assert.equal(opts.method, "POST");
  assert.equal(opts.redirect, "error");
  assert.equal(opts.body.get("phones"), phone.slice(1));
  assert.equal(opts.body.get("apikey"), config.smscApiKey);
  assert.equal(opts.body.get("sender"), "bytrix");
  assert.match(opts.body.get("mes"), /004251/);
  assert.ok(opts.body.get("mes").length <= 70);
  await assert.rejects(sendSmsCode(args), { status: 429 });
  assert.equal(requests.length, 1);

  for (const payload of [
    { id: 1, cnt: 2 },
    { error_code: 3, error: "fixture" },
    {},
  ]) {
    assert.equal(
      await sendSmsCode({
        ...args,
        db: counters(),
        request: async () => Response.json(payload),
      }),
      false,
    );
  }
  let attempts = 0;
  assert.equal(
    await sendSmsCode({
      ...args,
      db: counters(),
      request: async () => {
        attempts++;
        throw new Error("never expose this");
      },
    }),
    false,
  );
  assert.equal(attempts, 1);
});

test("SMS fails closed without explicit opt-in, credentials, region and budget", async () => {
  for (const change of [
    { smscApiKey: "" },
    { smscSender: "bad&value" },
    { otpDeliveryChannels: ["telegram"] },
    { smsDailyLimit: 0 },
    { smsDailyLimit: NaN },
    { allowOtpWithoutDelivery: true },
    { tenantOtpCode: "123456" },
  ]) {
    assert.equal(smsEnabled({ ...config, ...change }), false);
  }
  const sent = [];
  const args = {
    db: counters(),
    config: { ...config, smsDailyLimit: 1 },
    code: "123456",
    request: async (_, { body }) => {
      sent.push(body.get("phones"));
      return Response.json({ id: 1, cnt: 1 });
    },
  };
  for (const target of [
    "+77070000100",
    "+12025550123",
    "+74951234567",
    phone + ",79000000000",
  ]) {
    assert.equal(await sendSmsCode({ ...args, phone: target }), false);
  }
  assert.equal(
    await sendSmsCode({
      ...args,
      config: { ...args.config, smsKazakhstan: true },
      phone: "+77070000100",
    }),
    true,
  );
  await assert.rejects(sendSmsCode({ ...args, phone }), { status: 429 });
  assert.deepEqual(sent, ["77070000100"]);
});

function fixture() {
  const tenant = { role: "tenant", is_active: 1, id: "tenant1", phone };
  const worker = {
    role: "worker",
    is_active: 1,
    id: "worker1",
    email: "work@example.com",
  };
  const sent = [];
  const otpStore = new Map();
  let reset;
  const db = {
    data: { users: [tenant, worker] },
    getUserByEmail: (email) => (email === worker.email ? worker : null),
    getActiveOtpBindingsForUser: () => [
      { channel: "telegram", recipient_id: "1" },
      { channel: "vk", recipient_id: "2" },
    ],
    createPasswordReset: (value) => {
      reset = { code_hash: value.codeHash, id: "reset1", attempts: 0 };
    },
    getActivePasswordReset: () => reset,
    incrementPasswordResetAttempts: () => reset.attempts++,
    consumePasswordReset: () => {
      reset = null;
    },
  };
  let counter = 100000;
  const confirmations = createConfirmations({
    db,
    config,
    authChallenges: createAuthChallenges({ db, config, otpStore }),
    createOtpCode: () => String(++counter),
    normalizePhoneKey: (value) => value,
    sendTelegramText: async () => {
      sent.push("telegram");
      throw new Error("unavailable");
    },
    sendVkText: async () => {
      sent.push("vk");
    },
    sendEmail: async () => {
      sent.push("email");
    },
    sendSms: async () => {
      sent.push("sms");
      return true;
    },
  });
  return { confirmations, tenant, worker, db, sent, otpStore };
}

test("Tenant SMS is explicit, one time, account-bound and distinct from password reset", async () => {
  const { confirmations: c, tenant, worker, sent, otpStore } = fixture();
  assert.deepEqual((await c.requestTenantLogin(phone)).channels, ["vk"]);
  assert.deepEqual(sent, ["telegram", "vk"]);
  assert.deepEqual((await c.requestTenantLogin(phone, "sms")).channels, [
    "sms",
  ]);
  assert.deepEqual(sent, ["telegram", "vk", "sms"]);
  assert.ok(!JSON.stringify(otpStore.get(phone)).includes('"100002"'));
  assert.deepEqual((await c.requestPasswordReset(worker.email)).channels, [
    "vk",
    "email",
  ]);
  assert.throws(() => c.verifyTenantLogin(phone, "100001"), {
    code: "OTP_INVALID",
  });
  assert.throws(() => c.verifyTenantLogin(phone, "100003"), {
    code: "OTP_INVALID",
  });
  assert.throws(() => c.verifyPasswordReset(worker.email, "100002"), {
    code: "RESET_INVALID",
  });
  tenant.id = "new-owner";
  assert.throws(() => c.verifyTenantLogin(phone, "100002"), {
    code: "OTP_INVALID",
  });
  tenant.id = "tenant1";
  assert.equal(c.verifyTenantLogin(phone, "100002").id, tenant.id);
  assert.throws(() => c.verifyTenantLogin(phone, "100002"), {
    code: "OTP_EXPIRED",
  });
  assert.equal(c.verifyPasswordReset(worker.email, "100003").id, worker.id);
  assert.throws(() => c.verifyPasswordReset(worker.email, "100003"), {
    code: "RESET_INVALID",
  });
});

test("Disabled, unknown, staff and ambiguous accounts cannot incur SMS charges", async () => {
  const { confirmations: c, db, tenant, worker, sent, otpStore } = fixture();
  worker.phone = phone;
  tenant.is_active = 0;
  await c.requestTenantLogin(phone, "sms");
  await c.requestTenantLogin("+79990000101", "sms");
  tenant.is_active = 1;
  db.data.users.push({ ...tenant, id: "tenant2" });
  await c.requestTenantLogin(phone, "sms");
  assert.equal(sent.length, 0);
  assert.equal(otpStore.size, 0);
});
