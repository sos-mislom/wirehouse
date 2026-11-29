import test from "node:test";
import assert from "node:assert/strict";
import { nativeActFixture } from "./native-service-act-fixture.mjs";
import { applyNativeServiceActResult } from "../apps/api/src/domain/native-service-act-result.js";

test("Native paid-act receipts match the agreed, accepted work and exact source, without inventing payments", () => {
  const f = nativeActFixture();
  try {
    const before = structuredClone(f.db.data.service_acts);
    for (const patch of [{ contractId: "foreign-contract" }, { unitId: "foreign-unit" }, { total: f.proof.total + 1 }, { registerRows: 0 }, { accountingRows: 0 }]) {
      assert.throws(() => applyNativeServiceActResult(f.db, f.message, { ...f.proof, ...patch }), error => error.code === "NATIVE_ACT_PROOF_MISMATCH");
      assert.equal(f.message.result, null);
    }
    assert.throws(() => applyNativeServiceActResult(f.db, f.message, { ...f.proof, posted: false }), error => error.code === "VALIDATION_ERROR");
    applyNativeServiceActResult(f.db, f.message, f.proof);
    applyNativeServiceActResult(f.db, f.message, structuredClone(f.proof));
    assert.deepEqual(f.db.data.service_acts, before);
    assert.deepEqual(f.message.result, f.proof);
    assert.equal(f.db.data.billing_payments.length, 0);
    assert.equal(f.db.data.account_statements.length, 0);
    assert.throws(() => applyNativeServiceActResult(f.db, f.message, { ...f.proof, documentId: "another-native-document" }), error => error.code === "NATIVE_ACT_PROOF_CONFLICT");
    assert.deepEqual(f.message.result, f.proof);
  } finally { f.cleanup(); }
});
