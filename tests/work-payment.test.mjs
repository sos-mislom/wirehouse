import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { saveSource, saveAccount } from "../apps/api/src/domain/accounting.js";
import {
  workflowFor,
  saveTerms,
  decideTicket,
} from "../apps/api/src/domain/ticket-workflow.js";
import { workPaymentFor } from "../apps/api/src/domain/work-payment.js";
import { workflowView } from "../apps/api/src/domain/ticket-view.js";
import { decisionInput } from "../packages/contracts/src/business-workflows.ts";

export function paymentFixture() {
  const f = fixture();
  const source = saveSource(f.db, f.admin, null, {
    name: "Бухгалтерия",
    environment: "test",
    active: true,
  });
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: "payment-fixture-account",
    number: "ЛС-101",
    status: "active",
    validFrom: f.lease.start_date,
    validTo: null,
  });
  const tenant = f.db.getTenantPortalUser(f.tenant.id);
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    tenantId: f.tenant.id,
    leaseId: f.lease.id,
    assignedTo: f.worker.id,
    createdBy: tenant.id,
    category: "other",
    priority: "medium",
    title: "Платная работа",
    description: "Проверка оплаты",
  });
  const current = () => workflowFor(f.db, ticket.id);
  const terms = (amount = 1500) =>
    f.db.transaction(() =>
      saveTerms(f.db, f.manager, ticket.id, {
        updatedAt: current().updatedAt,
        paid: true,
        amount,
        accountId: account.id,
        requireBeforePhoto: false,
        requireAfterPhoto: false,
      }),
    );
  const action = (actor, action, reason = "", stamp = current().updatedAt) =>
    f.db.transaction(() =>
      decideTicket(f.db, actor, ticket.id, {
        updatedAt: stamp,
        action,
        reason,
      }),
    );
  terms();
  return {
    ...f,
    source,
    account,
    tenantActor: tenant,
    ticket,
    current,
    terms,
    action,
  };
}

test("Only authorized billing staff can confirm agreed work payment; approval itself is not payment", () => {
  const f = paymentFixture();
  try {
    assert.equal(workPaymentFor(f.db, f.current()).status, "unconfirmed");
    assert.throws(
      () => f.action(f.manager, "confirm_payment", "Банковская выписка"),
      /согласуйте/,
    );
    f.action(f.tenantActor, "approve");
    assert.equal(workPaymentFor(f.db, f.current()).status, "unconfirmed");
    assert.throws(
      () => f.action(f.tenantActor, "confirm_payment", "Сам себе подтвердил"),
      (error) => error.status === 403,
    );
    assert.throws(
      () => f.action(f.worker, "confirm_payment", "Подтверждение"),
      (error) => error.status === 403,
    );
    const readonly = {
      ...f.manager,
      permissions: ["workspace.read", "finance.read"],
    };
    assert.throws(
      () => f.action(readonly, "confirm_payment", "Нет права на запись"),
      (error) => error.status === 403,
    );
    assert.throws(
      () => f.action(f.manager, "confirm_payment", "  "),
      /основание/,
    );
    assert.equal(
      decisionInput.safeParse({
        updatedAt: f.current().updatedAt,
        action: "confirm_payment",
        reason: "   ",
      }).success,
      false,
    );
    assert.equal(
      f.db.data.ticket_decisions.filter((x) => x.action === "confirm_payment")
        .length,
      0,
    );
  } finally {
    f.cleanup();
  }
});

test("Payment preserves actor/time/version and never creates regular accounting entries; changes retain original fact", () => {
  const f = paymentFixture();
  try {
    f.action(f.tenantActor, "approve");
    const originalBilling = structuredClone({
      statements: f.db.data.account_statements,
      payments: f.db.data.billing_payments,
      invoices: f.db.data.billing_invoices,
    });
    const stamp = f.current().updatedAt;
    f.action(f.manager, "confirm_payment", "Выписка банка № 17 от 28.11.2026");
    let view = workPaymentFor(f.db, f.current());
    assert.equal(view.status, "confirmed");
    assert.equal(view.confirmation.amount, 1500);
    assert.equal(view.confirmation.confirmedBy, f.manager.id);
    assert.ok(view.confirmation.confirmedAt);
    const receipt = structuredClone(f.db.data.ticket_decisions.at(-1));
    assert.throws(
      () => f.action(f.manager, "confirm_payment", "Дубль", stamp),
      /изменена/,
    );
    assert.throws(
      () => f.action(f.manager, "confirm_payment", "Дубль с новой версией"),
      /уже подтверждена/,
    );
    assert.deepEqual(
      {
        statements: f.db.data.account_statements,
        payments: f.db.data.billing_payments,
        invoices: f.db.data.billing_invoices,
      },
      originalBilling,
    );
    f.terms(1700);
    view = workPaymentFor(f.db, f.current());
    assert.equal(view.status, "previous_terms");
    assert.equal(view.confirmation.amount, 1500);
    assert.deepEqual(
      f.db.data.ticket_decisions.find((x) => x.id === receipt.id),
      receipt,
    );
    assert.throws(
      () => f.action(f.manager, "confirm_payment", "Новые условия"),
      /согласуйте/,
    );
    f.action(f.tenantActor, "approve");
    f.action(
      f.manager,
      "confirm_payment",
      "Доплата согласована по выписке №18",
    );
    assert.equal(workPaymentFor(f.db, f.current()).confirmation.amount, 1700);
    assert.equal(
      f.db.data.ticket_decisions.filter((x) => x.action === "confirm_payment")
        .length,
      2,
    );
  } finally {
    f.cleanup();
  }
});

test("Revocation is explicit and audited as a new immutable decision; financial details are not exposed to workers", () => {
  const f = paymentFixture();
  try {
    f.action(f.tenantActor, "approve");
    f.action(f.manager, "confirm_payment", "Основание №19");
    const receipt = structuredClone(f.db.data.ticket_decisions.at(-1));
    assert.equal(workflowView(f.db, f.worker, f.ticket.id).payment, null);
    assert.equal(
      workflowView(f.db, f.worker, f.ticket.id).capabilities.payment,
      false,
    );
    assert.equal(
      workflowView(f.db, f.worker, f.ticket.id).decisions.at(-1).reason,
      "",
    );
    assert.equal(
      workflowView(f.db, f.tenantActor, f.ticket.id).payment.status,
      "confirmed",
    );
    assert.equal(
      workflowView(f.db, f.tenantActor, f.ticket.id).capabilities.payment,
      false,
    );
    assert.throws(() => f.action(f.manager, "revoke_payment", ""), /основание/);
    f.action(f.manager, "revoke_payment", "Ошибочно выбран платёж");
    const revoked = workPaymentFor(f.db, f.current());
    assert.equal(revoked.status, "revoked");
    assert.equal(
      revoked.confirmation.revocationReason,
      "Ошибочно выбран платёж",
    );
    assert.ok(revoked.confirmation.revokedAt);
    assert.deepEqual(
      f.db.data.ticket_decisions.find((x) => x.id === receipt.id),
      receipt,
    );
    assert.throws(
      () => f.action(f.manager, "revoke_payment", "Повтор"),
      /Нет действующего/,
    );
  } finally {
    f.cleanup();
  }
});
