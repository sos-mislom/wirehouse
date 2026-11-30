import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { saveSource, saveExternalLink, rotateSourceToken } from "../../apps/api/src/domain/accounting.js";
import { saveOperation } from "../../apps/api/src/operations.js";

test("A common reading and immutable native allocations survive PostgreSQL, authenticated source ACK and lost-response replay", { timeout: 180000 }, async t => {
  if (!process.env.TEST_POSTGRES_URL) return t.skip("TEST_POSTGRES_URL is required");
  const f = fixture(); t.after(f.cleanup);
  const source = saveSource(f.db, f.admin, null, { name: "Учёт аренды", environment: "test", active: true });
  const credential = rotateSourceToken(f.db, source.id);
  const unit = f.db.createUnit({ propertyId: f.property.id, number: "102", floor: 1, area: 50, type: "office", status: "vacant" });
  const lease = f.db.createLease({ tenantId: f.tenant.id, unitId: unit.id, contractNumber: "A-2", stage: "active", startDate: f.lease.start_date, endDate: f.lease.end_date, ratePerSqm: 100, deposit: 0, indexationPct: 0 });
  const meter = saveOperation(f.db, f.manager, "meters", null, { propertyId: f.property.id, unitId: null, name: "Общий водомер", scope: "common", resource: "water", serialNumber: "26049139", tariff: 0, initialValue: 0, responsibleId: f.worker.id, active: true });
  for (const [entityType, externalId, localId] of [["properties", "property-native", f.property.id], ["units", "unit-native-1", f.unit.id], ["units", "unit-native-2", unit.id], ["leases", "contract-native-1", f.lease.id], ["leases", "contract-native-2", lease.id], ["meters", "meter-native", meter.id]])
    saveExternalLink(f.db, { sourceId: source.id, entityType, externalId, localId, version: 1 });
  const { pg, call } = await startBusinessHttp(t, f);
  const today = new Date().toISOString().slice(0, 10);
  const period = await call("/api/readings/periods", f.manager, "POST", { propertyId: f.property.id, name: "Показания", startsOn: today.slice(0, 7) + "-01", endsOn: today, photoRequired: false, thresholdPercent: 50 });
  assert.equal(period.status, 200, JSON.stringify(period.body));
  const submitted = await call("/api/readings/submissions", f.worker, "POST", { meterId: meter.id, periodId: period.body.item.id, accountId: null, photoDocumentId: null, value: 10 });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const accepted = await call(`/api/readings/submissions/${submitted.body.item.id}/review`, f.manager, "POST", { updatedAt: submitted.body.item.updatedAt, accepted: true, reason: "Фото и показание сверены" });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const publicRow = async () => {
    const response = await call("/api/readings", f.worker);
    assert.equal(response.status, 200);
    return response.body.submissions.find(item => item.id === submitted.body.item.id);
  };
  assert.equal((await publicRow()).accountingTransferredAt, null);
  const route = `/api/integrations/accounting/${source.id}/outbox/${accepted.body.item.outboxId}/ack`;
  const proof = { submissionId: accepted.body.item.id, documentId: "native-document-1", documentKind: "АР_АктСнятияПоказанийСчетчика", number: "000000017", date: today, posted: true, meterId: "meter-native", previous: 0, value: 10, registerRows: 2, allocations: [
    { contractId: "contract-native-1", unitId: "unit-native-1", coefficient: 0.6, consumption: 6, amount: 375 },
    { contractId: "contract-native-2", unitId: "unit-native-2", coefficient: 0.4, consumption: 4, amount: 250 },
  ] };
  const wrong = structuredClone(proof); wrong.allocations[1].contractId = "foreign-contract";
  assert.equal((await call(route, credential.token, "POST", { accepted: true, result: wrong })).status, 409);
  assert.equal((await call(route, f.admin, "POST", { accepted: true, result: proof })).status, 401);
  let state = await pg.readState();
  assert.equal(state.exchange_outbox.find(item => item.id === accepted.body.item.outboxId).status, "pending");
  assert.equal(state.resource_readings.find(item => item.meterId === meter.id).amount, 0);
  assert.equal((await publicRow()).accountingTransferredAt, null, "Rejected/foreign ACK cannot mark transfer");
  const ack = await call(route, credential.token, "POST", { accepted: true, result: proof });
  assert.equal(ack.status, 200, JSON.stringify(ack.body));
  assert.deepEqual(ack.body.item.result, proof);
  const transferred = await publicRow();
  assert.equal(transferred.status, "accepted", "Engineer acceptance remains separate from delivery");
  assert.equal(transferred.accountingTransferredAt, ack.body.item.updatedAt);
  assert.equal("result" in transferred, false, "Native money/allocation proof stays private");
  assert.equal((await call(route, credential.token, "POST", { accepted: true, result: proof })).status, 200);
  const changed = structuredClone(proof); changed.allocations[0].amount = 400;
  assert.equal((await call(route, credential.token, "POST", { accepted: true, result: changed })).body.code, "NATIVE_READING_PROOF_CONFLICT");
  state = await pg.readState();
  const readings = state.resource_readings.filter(item => item.meterId === meter.id);
  assert.equal(readings.length, 1); assert.equal(readings[0].amount, 625);
  assert.deepEqual(readings[0].allocations.map(item => item.amount), [375, 250]);
  assert.equal(state.exchange_outbox.filter(item => item.kind === "readings").length, 1);
  assert.equal(state.exchange_outbox.find(item => item.id === accepted.body.item.outboxId).status, "applied");
  assert.equal((await publicRow()).accountingTransferredAt, transferred.accountingTransferredAt, "Replay preserves the first ACK time");
  const history = state.audit_log.filter(event => event.entityType === "reading_submissions" && event.entityId === submitted.body.item.id);
  assert.ok(history.some(event => event.action === "created" && event.changes.after.status === "pending"));
  assert.ok(history.some(event => event.action === "updated" && event.changes.before.status === "pending" && event.changes.after.status === "accepted" && event.actorId === f.manager.id));
  assert.ok(state.audit_log.some(event => event.entityType === "exchange_outbox" && event.entityId === accepted.body.item.outboxId && event.action === "updated" && event.changes.after.status === "applied" && event.changes.after.result.documentId === proof.documentId), "Existing audit records the actual native ACK transition");
});
