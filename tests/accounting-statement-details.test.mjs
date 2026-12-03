import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { statementInput } from "../packages/contracts/src/accounting.ts";
import {
  saveSource,
  saveAccount,
  processExchange,
} from "../apps/api/src/domain/accounting.js";
import { createAccountingRoutes } from "../apps/api/src/routes/accounting.js";
import { saveAssignment } from "../apps/api/src/domain/context-access.js";

const statement = (lines, overrides = {}) => ({
  externalId: "statement-source-1",
  accountExternalId: "account-source-1",
  period: "2026-11",
  opening: 125,
  charged: 100,
  paid: 0,
  closing: 225,
  lines,
  asOf: "2026-11-28T09:00:00Z",
  version: 1,
  ...overrides,
});
const packet = (...items) => ({
  messageId: crypto.randomUUID(),
  environment: "test",
  schemaVersion: 1,
  kind: "statements",
  items,
});
const sourceAndAccount = (f) => {
  const source = saveSource(f.db, f.admin, null, {
    name: "Источник 1С",
    environment: "test",
    active: true,
  });
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: "account-source-1",
    number: "ЛС-001",
    status: "active",
    validFrom: "2026-01-01",
    validTo: null,
  });
  return { source, account };
};

test("Legacy statement lines remain unchanged and acquire no invented status or VAT", () => {
  const legacy = { service: "Аренда", amount: 100 };
  const parsed = statementInput.parse(statement([legacy]));
  assert.deepEqual(parsed.lines, [legacy]);
  const f = fixture();
  try {
    const { source, account } = sourceAndAccount(f);
    const message = packet(parsed);
    assert.equal(
      processExchange(f.db, source.id, message, "test").status,
      "applied",
    );
    const saved = f.db.data.account_statements[0];
    assert.equal(saved.accountId, account.id);
    assert.equal(saved.period, "2026-11");
    assert.deepEqual(saved.lines, [legacy]);
    assert.equal(Object.hasOwn(saved.lines[0], "status"), false);
    assert.equal(Object.hasOwn(saved.lines[0], "vatAmount"), false);
    assert.equal(
      processExchange(f.db, source.id, message, "test").duplicate,
      true,
    );
    assert.equal(f.db.data.account_statements.length, 1);
  } finally {
    f.cleanup();
  }
});

test("Source charge status, exact VAT, currency and identity persist; older and conflicting revisions cannot overwrite them", () => {
  const f = fixture();
  try {
    const { source } = sourceAndAccount(f);
    // The explicit tax is deliberately not recomputed from amount/rate.
    const line = {
      externalId: "native-register-line-1",
      service: "Услуги эксплуатации",
      amount: 100,
      status: "active",
      vatRate: "20/120",
      vatAmount: 17.13,
      currency: "EUR",
    };
    const first = packet(statement([line], { version: 2 }));
    assert.equal(
      processExchange(f.db, source.id, first, "test").status,
      "applied",
    );
    assert.deepEqual(f.db.data.account_statements[0].lines, [line]);
    const before = structuredClone(f.db.data.account_statements);
    const older = packet(statement([{ service: "Старая сумма", amount: 100 }]));
    assert.equal(
      processExchange(f.db, source.id, older, "test").result.skipped,
      1,
    );
    assert.deepEqual(f.db.data.account_statements, before);
    const conflict = packet(
      statement([{ ...line, status: "draft", vatAmount: 12 }], { version: 2 }),
    );
    const failed = processExchange(f.db, source.id, conflict, "test");
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /версия.*данные начисления/i);
    assert.deepEqual(f.db.data.account_statements, before);
    assert.equal(
      processExchange(f.db, source.id, first, "test").duplicate,
      true,
    );
    assert.equal(f.db.data.account_statements.length, 1);
    assert.equal(f.db.data.account_statements[0].lines[0].status, "active");
  } finally {
    f.cleanup();
  }
});

test("A package with malformed tax or duplicate line identities rolls back every business statement", () => {
  const f = fixture();
  try {
    const { source } = sourceAndAccount(f);
    const valid = statement([{ service: "Аренда", amount: 100 }]);
    for (const malformed of [
      { service: "Неверный налог", amount: 100, vatAmount: "17.1301" },
      { service: "Неверный налог", amount: 100, vatRate: -1 },
      { service: "Неверный статус", amount: 100, status: "" },
      { service: "Неверная валюта", amount: 100, currency: "EURO" },
    ]) {
      const result = processExchange(
        f.db,
        source.id,
        packet(
          valid,
          statement([malformed], {
            externalId: "second-statement",
            period: "2026-12",
          }),
        ),
        "test",
      );
      assert.equal(result.status, "failed");
      assert.equal(f.db.data.account_statements.length, 0);
    }
    const repeated = { externalId: "same-line", service: "Повтор", amount: 50 };
    const failed = processExchange(
      f.db,
      source.id,
      packet(statement([repeated, repeated])),
      "test",
    );
    assert.equal(failed.status, "failed");
    assert.equal(f.db.data.account_statements.length, 0);
    assert.ok(
      f.db.data.exchange_inbox.every((item) => item.status === "failed"),
    );
  } finally {
    f.cleanup();
  }
});

test("Account-only HTTP projection preserves explicit tax/status without leaking a different account's details", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const { source, account } = sourceAndAccount(f);
  const foreign = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.otherLease.id,
    externalId: "foreign-account",
    number: "Другой ЛС",
    status: "active",
    validFrom: "2026-01-01",
    validTo: null,
  });
  const own = {
    service: "Аренда",
    amount: 100,
    status: "posted",
    vatRate: 0,
    vatAmount: 0,
  };
  const secret = {
    service: "Чужая услуга",
    amount: 100,
    status: "paid",
    vatRate: 20,
    vatAmount: 8.77,
  };
  const result = processExchange(
    f.db,
    source.id,
    packet(
      statement([own]),
      statement([secret], {
        externalId: "foreign-statement",
        accountExternalId: foreign.externalId,
      }),
    ),
    "test",
  );
  assert.equal(result.status, "applied");
  const actor = f.db.getTenantPortalUser(f.tenant.id);
  f.db.data.user_assignments = f.db.data.user_assignments.filter(
    (a) => a.userId !== actor.id,
  );
  saveAssignment(f.db, f.admin, null, {
    userId: actor.id,
    businessRole: "tenant",
    scopeType: "account",
    scopeId: account.id,
    permissions: ["workspace.read", "finance.read"],
    validFrom: "2020-01-01",
    validTo: null,
    retainHistory: true,
    reason: "Only this personal account",
  });
  let response;
  const route = createAccountingRoutes({
    db: f.db,
    requireAuth: () => actor,
    ok: (_res, body) => {
      response = body;
    },
    json: () => assert.fail("An authorized read must not fail"),
    exchangeEnvironment: "test",
    getScopedLease: () => null,
  });
  await route(
    { method: "GET" },
    {},
    new URL("http://localhost/api/accounting"),
  );
  assert.equal(response.accounts.length, 1);
  assert.equal(response.statements.length, 1);
  assert.equal(response.statements[0].accountId, account.id);
  assert.equal(response.statements[0].period, "2026-11");
  assert.deepEqual(response.statements[0].lines, [own]);
  assert.equal(JSON.stringify(response).includes("Чужая услуга"), false);
});

test("Statement balances are exact in minor units across JSON decimals and strings", () => {
  const values = (opening, charged, paid, closing) => statement([{ service: "Аренда", amount: "0.29", vatAmount: "0.01" }], { opening, charged, paid, closing });
  const result = statementInput.parse(values("0.10", 0.20, "0.01", 0.29));
  assert.equal(result.closing, 0.29);
  assert.equal(result.lines[0].amount, 0.29);
  assert.equal(result.lines[0].vatAmount, 0.01);
  assert.equal(statementInput.safeParse(values("0.10", 0.20, 0, 0.29)).success, false);
  assert.equal(statementInput.safeParse(values(0, 0.30000000000000004, 0, 0.30)).success, false);
  assert.equal(statementInput.safeParse(values("0,10", "0.20", 0, "0.30")).success, false);
  assert.equal(statementInput.parse(values("999999999999.99", 0.01, 0, "1000000000000.00")).closing, 1e12);
});
