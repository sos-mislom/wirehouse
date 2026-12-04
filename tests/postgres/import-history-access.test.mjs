import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { createFixtureAccessToken } from "../session-fixtures.mjs";

test("import lists, signed-in exports, rollback and dry-run respect the assigned role and portfolio", async t => {
  const f = fixture();
  t.after(f.cleanup);
  const second = f.db.createUser({ fullName:"Второй управляющий", email:"second@example.invalid",
    role:"manager", propertyId:f.other.id, password:"test-password-123" });
  const batch = (creator, unit) => f.db.createImportBatch({ templateId:"units", fileName:"units.csv",
    createdBy:creator?.id, operations:[{ action:"update", entity_type:"unit", entity_id:unit.id, before:{ area:unit.area } }] });
  const approval = actor => f.db.createImportApproval({ requestedBy:actor?.id, templateId:"units", mode:"create",
    fileName:"units.csv", contentBase64:Buffer.from("property,number,area\n" + f.property.name + ",901,15").toString("base64") });
  const own = batch(f.manager, f.unit);
  const foreign = batch(second, f.otherUnit);
  const moved = batch(f.manager, f.otherUnit);
  const old = batch(null, f.unit);
  const approved = batch(f.admin, f.unit);
  const ownRequest = approval(f.manager), pending = approval(f.manager), otherRequest = approval(second);
  f.db.markImportApprovalApproved(ownRequest.id, f.admin.id, approved.id);
  const { call, base, secret } = await startBusinessHttp(t, f);
  const ids = result => {
    assert.equal(result.status, 200);
    return result.body.items.map(item => item.id).sort();
  };
  const managerBatches = await call("/api/import-batches", f.manager);
  assert.deepEqual(ids(managerBatches), [own.id, approved.id, moved.id].sort());
  assert.equal(managerBatches.body.items.find(row => row.id === own.id).canAccessOperations, true);
  assert.equal(managerBatches.body.items.find(row => row.id === moved.id).canAccessOperations, false);
  assert.equal((await call("/api/import-batches/" + moved.id + "/audit-export", f.manager)).status, 403);
  assert.deepEqual(ids(await call("/api/import-approvals", f.manager)), [ownRequest.id, pending.id].sort());
  assert.deepEqual(ids(await call("/api/import-batches", second)), [foreign.id]);
  assert.deepEqual(ids(await call("/api/import-approvals", second)), [otherRequest.id]);
  assert.deepEqual(ids(await call("/api/import-batches", f.admin)), [old.id, own.id, foreign.id, approved.id, moved.id].sort());
  assert.equal((await call("/api/import-batches", f.worker)).status, 403);
  const token = createFixtureAccessToken({ sub:f.manager.id }, secret);
  const report = await fetch(base + "/api/import-batches/" + approved.id + "/audit-export", {
    headers:{ Authorization:"Bearer " + token } });
  assert.equal(report.status, 200);
  assert.ok((await report.arrayBuffer()).byteLength > 0);
  const dryRun = async property => call("/api/imports/units", f.manager, "POST", {
    fileName:"units.csv", dryRun:true, contentBase64:Buffer.from("property,number,area\n" +
      property.name + ",901,15").toString("base64") });
  assert.equal((await dryRun(f.property)).body.summary.ready, 1);
  assert.equal((await dryRun(f.other)).body.summary.errors, 1);
  const decision = await call("/api/import-approvals/" + pending.id + "/approve", f.admin, "POST", {});
  assert.equal(decision.status, 200);
  assert.equal(decision.body.item.decidedBy, f.admin.id);
  assert.equal(decision.body.result.batch.createdBy, f.manager.id);
  assert.equal(decision.body.result.batch.canAccessOperations, true);
  const outsideDecision = await call("/api/import-approvals/" + otherRequest.id + "/approve", f.admin, "POST", {});
  assert.equal(outsideDecision.status, 400, outsideDecision.body.error);
  assert.equal((await call("/api/import-approvals", second)).body.items[0].status, "pending");
  const rollback = await call("/api/import-batches/" + own.id + "/rollback", f.manager, "POST", {});
  assert.equal(rollback.status, 200);
  assert.equal(rollback.body.item.canAccessOperations, true);
  assert.equal((await call("/api/import-batches/" + foreign.id + "/audit-export", f.manager)).status, 404);
});
