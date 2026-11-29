import test from "node:test";
import assert from "node:assert/strict";
import { createAuthChallenges } from "../apps/api/src/services/auth-challenges.js";
import { requestContracts } from "../packages/contracts/src/requests.ts";

test("Tenant password inputs are strict and cannot select a staff role or bypass native client validation", () => {
  const schema = requestContracts.find(
    (row) =>
      row.method === "POST" && row.path.test("/api/auth/tenant/password-login"),
  ).schema;
  assert.equal(
    schema.safeParse({
      phone: "+79990000101",
      password: "valid-existing-password",
    }).success,
    true,
  );
  for (const body of [
    { phone: "+79990000101", password: "password", role: "admin" },
    { phone: "+79990000101", password: "" },
    { phone: "name@test.local", password: "password" },
    {
      phone: "+79990000101",
      password: "password",
      client: { transport: "native", deviceId: "wrong", deviceLabel: "Phone" },
    },
  ])
    assert.equal(schema.safeParse(body).success, false);
});

test("Tenant MFA tokens have a separate purpose and cannot enter staff or enrollment completion", async () => {
  const store = new Map(),
    service = createAuthChallenges({
      db: {},
      config: { jwtSecret: "owned-purpose-unit", mfaChallengeTtlMs: 300000 },
      otpStore: new Map(),
      mfaChallengeStore: store,
    });
  const tenant = { id: "tenant-existing", role: "tenant" },
    client = { transport: "native" },
    challenge = service.createMfaChallenge(tenant, client, {
      loginPurpose: "tenant-password",
    });
  assert.equal(store.get(challenge.mfaToken).purpose, "tenant-password");
  await assert.rejects(
    service.verifyMfaChallenge(challenge.mfaToken, "123456", "login"),
    (error) => error.code === "CHALLENGE_INVALID",
  );
  await assert.rejects(
    service.verifyMfaChallenge(challenge.mfaToken, "123456", "enroll"),
    (error) => error.code === "CHALLENGE_INVALID",
  );
  assert.equal(store.get(challenge.mfaToken).attempts, 0);
  const staff = service.createMfaChallenge(
    { id: "staff", role: "worker" },
    client,
  );
  assert.equal(store.get(staff.mfaToken).purpose, "login");
  await assert.rejects(
    service.verifyMfaChallenge(staff.mfaToken, "123456", "tenant-password"),
    (error) => error.code === "CHALLENGE_INVALID",
  );
  assert.throws(() =>
    service.createMfaChallenge(tenant, client, { loginPurpose: "unexpected" }),
  );
});
