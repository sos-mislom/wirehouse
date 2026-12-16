import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test(
  "HTTP SMS request, quota, replay and mandatory second factor with an isolated gateway",
  { timeout: 110_000 },
  async (t) => {
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    Object.assign(f.db.getById("users", tenant.id), {
      totp_enabled: 1,
      totp_secret: "JBSWY3DPEHPK3PXP",
    });
    const gateway = path.join(f.dir, "fake-smsc.mjs");
    await writeFile(
      gateway,
      `
    import { writeFileSync } from 'node:fs';
    globalThis.fetch = async (url, opts) => {
      if (url !== "https://smsc.ru/sys/send.php" || opts.method !== "POST" ||
          opts.body.get("phones") !== "79990000101") throw Error("Unexpected request");
      writeFileSync(new URL("./fixture-code", import.meta.url), opts.body.get("mes").match(/[0-9]{6}/)[0], {flag:"wx"});
      return Response.json({id: 1, cnt: 1});
    };
  `,
    );
    const { call, pg } = await startBusinessHttp(t, f, {
      startupTimeoutMs: 90_000,
      env: {
        NODE_OPTIONS: "--import=" + pathToFileURL(gateway).href,
        SMSC_API_KEY: "fake-smsc-fixture",
        SMSC_SENDER: "",
        SMS_DAILY_LIMIT: "5",
        OTP_DELIVERY_CHANNELS: "sms",
        ALLOW_OTP_WITHOUT_DELIVERY: "false",
        TENANT_OTP_CODE: "",
      },
    });
    const onboarding = await call("/api/auth/tenant/onboarding");
    assert.equal(onboarding.body.smsEnabled, true);
    assert.equal(onboarding.body.messengerOtpEnabled, false);
    assert.ok(!JSON.stringify(onboarding.body).includes("fake-smsc-fixture"));
    const client = {
      transport: "native",
      deviceId: crypto.randomUUID(),
      deviceLabel: "SMS test",
    };
    const post = (name, body) =>
      call("/api/auth/tenant/" + name, null, "POST", {
        phone: tenant.phone,
        client,
        ...body,
      });
    assert.equal((await post("request-otp", {})).status, 503);
    const sent = await post("request-otp", { channel: "sms" });
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.body.channels, ["sms"]);
    const otp = await readFile(path.join(f.dir, "fixture-code"), "utf8");
    assert.equal(
      (await post("request-otp", { channel: "sms", phone: "89990000101" }))
        .status,
      429,
    );
    assert.equal(
      (
        await pg.pool.query(
          "SELECT count FROM warehouse.auth_rate_limits WHERE namespace='sms:total'",
        )
      ).rows[0].count,
      1,
    );
    const challenge = await post("verify-otp", { otp });
    assert.equal(challenge.status, 200);
    assert.equal(challenge.body.mfaRequired, true);
    assert.ok(challenge.body.mfaToken && !challenge.body.token);
    assert.equal((await post("verify-otp", { otp })).status, 401);
  },
);
