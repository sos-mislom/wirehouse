import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test("Manager invitations, staff creation and team visibility follow the current property assignment", { timeout: 180000 }, async (t) => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL is required");
  const f = fixture();
  t.after(f.cleanup);
  const grant = f.db.data.user_assignments.find((row) => row.userId === f.manager.id);
  const { call, pg } = await startBusinessHttp(t, f, {
    startupTimeoutMs: 120000,
    env: { TELEGRAM_BOT_TOKEN: "fixture-token", TELEGRAM_WEBHOOK_SECRET: "fixture-webhook-secret" },
  });
  const staff = (propertyId, email) => ({
    fullName: "Сотрудник смены", email, phone: "+79990000121",
    password: "fixture-password-123", role: "worker", propertyId,
  });
  const customer = {
    name: "Арендатор Север", contactName: "Диспетчер", inn: "1234567891",
    phone: "+79990000122", email: "tenant-2@example.invalid", riskLevel: "low",
  };
  const invite = (userId) => call("/api/integrations/link-code", f.manager, "POST", { userId, channel: "telegram" });
  const overview = async () => {
    const reply = await call("/api/dashboard/overview", f.manager);
    assert.equal(reply.status, 200);
    return reply.body;
  };
  const employee = await call("/api/users", f.manager, "POST", staff(f.property.id, "north@example.invalid"));
  assert.equal(employee.status, 201, JSON.stringify(employee.body));
  assert.equal((await invite(employee.body.item.id)).status, 200);
  assert.equal((await call("/api/tenants", f.manager, "POST", customer)).status, 201);
  assert.ok((await overview()).team.some((member) => member.id === employee.body.item.id));

  const revoke = await call("/api/access/assignments/" + grant.id + "/revoke", f.admin, "POST", { reason: "Смена объекта" });
  assert.equal(revoke.status, 200);
  const after = await overview();
  assert.deepEqual(after.properties, []);
  assert.deepEqual(after.team.map((member) => member.id), [f.manager.id]);
  assert.equal((await invite(employee.body.item.id)).status, 403);
  const blockedEmail = "closed@example.invalid";
  assert.equal((await call("/api/users", f.manager, "POST", staff(f.property.id, blockedEmail))).status, 403);
  assert.equal((await call("/api/tenants", f.manager, "POST", { ...customer, inn: "1234567892" })).status, 403);

  const unitOnly = await call("/api/access/assignments", f.admin, "POST", {
    userId: f.manager.id, businessRole: "manager", scopeType: "unit", scopeId: f.unit.id,
    permissions: ["workspace.read"], validFrom: "2020-01-01", validTo: null,
    retainHistory: false, reason: "Осмотр одного помещения",
  });
  assert.equal(unitOnly.status, 200);
  const partial = await overview();
  assert.ok(partial.units.some((unit) => unit.id === f.unit.id));
  assert.deepEqual(partial.team.map((member) => member.id), [f.manager.id]);
  const changed = await call("/api/access/assignments", f.admin, "POST", {
    userId: f.manager.id, businessRole: "manager", scopeType: "property", scopeId: f.other.id,
    permissions: ["workspace.read", "users.manage"], validFrom: "2020-01-01", validTo: null,
    retainHistory: false, reason: "Назначение на другой объект",
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  const otherWorker = await call("/api/users", f.manager, "POST", {
    ...staff(f.other.id, "south@example.invalid"), phone: "+79990000123",
  });
  assert.equal(otherWorker.status, 201);
  assert.equal((await invite(otherWorker.body.item.id)).status, 200);
  const team = (await overview()).team.map((member) => member.id);
  assert.ok(team.includes(otherWorker.body.item.id));
  assert.ok(!team.includes(employee.body.item.id));
  assert.equal((await invite(employee.body.item.id)).status, 403);
  const state = await pg.readState();
  assert.ok(!state.users.some((user) => user.email === blockedEmail));
  assert.ok(!state.tenants.some((tenant) => tenant.inn === "1234567892"));
  assert.equal(state.bot_link_codes.length, 2);
});
