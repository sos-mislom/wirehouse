import test from "node:test";
import assert from "node:assert/strict";
import { roomFixture } from "./room-context-fixture.mjs";

for (const businessRole of ["tenant", "owner"]) test(`Room card inputs for ${businessRole} contain only the exact permitted room, contract and source account`, async t => {
  const f = roomFixture(); t.after(f.cleanup); f.assign(businessRole);
  const before = JSON.stringify(f.db.data), { overview, accounting } = await f.payload();
  assert.deepEqual(overview.units.map(row => row.id), [f.unit.id]);
  assert.deepEqual(overview.properties.map(row => row.id), [f.property.id]);
  assert.deepEqual(overview.leases.map(row => row.id), [f.lease.id]);
  assert.deepEqual(new Set(accounting.accounts.map(row => row.id)), new Set([f.accounts[0].id, f.secondAccount.id]));
  assert.equal(accounting.accounts[0].leaseId, f.lease.id);
  assert.equal(accounting.accounts[0].sourceId, f.sources[0].id);
  assert.equal(accounting.sources.some(row => row.id === f.sources[1].id), false);
  assert.equal(JSON.stringify({ overview, accounting }).includes("Закрытый адрес"), false);
  assert.equal(JSON.stringify(f.db.data), before, "Existing reads do not mutate any business or access facts");
});

test("Manager room card uses the existing property scope and exposes no foreign equal-number records", async t => {
  const f = roomFixture(); t.after(f.cleanup);
  const { overview, accounting } = await f.payload(f.manager);
  assert.deepEqual(overview.units.map(row => row.id), [f.unit.id]);
  assert.deepEqual(overview.leases.map(row => row.id), [f.lease.id]);
  assert.deepEqual(new Set(accounting.accounts.map(row => row.id)), new Set([f.accounts[0].id, f.secondAccount.id]));
  assert.notEqual(f.accounts[0].sourceId, f.accounts[1].sourceId);
  assert.equal(f.accounts[0].number, f.accounts[1].number);
});

test("A room remains readable when financial access is absent; no account is inferred from unit number", async t => {
  const f = roomFixture(); t.after(f.cleanup);
  const actor = { ...f.manager, permissions: ["workspace.read"] };
  const { overview, accounting } = await f.payload(actor);
  assert.deepEqual(overview.units.map(row => row.id), [f.unit.id]);
  assert.deepEqual(overview.leases, []);
  assert.deepEqual(accounting.accounts, []);
});
