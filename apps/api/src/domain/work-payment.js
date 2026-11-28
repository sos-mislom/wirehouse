import { contextCan, requireContext } from "./context-access.js";
import { businessError, requiredRecord } from "./accounting.js";

export function workPaymentFor(db, workflow) {
  const events = db.data.ticket_decisions.filter(
    (row) =>
      row.ticketId === workflow.ticketId &&
      ["confirm_payment", "revoke_payment"].includes(row.action),
  );
  const latest = events.at(-1);
  const receipt = events.findLast((row) => row.action === "confirm_payment");
  if (!receipt?.snapshot?.manualPayment)
    return { status: "unconfirmed", confirmation: null };
  const fact = receipt.snapshot.manualPayment;
  return {
    status:
      latest.action === "revoke_payment"
        ? "revoked"
        : receipt.termsVersion === workflow.termsVersion
          ? "confirmed"
          : "previous_terms",
    confirmation: {
      id: receipt.id,
      amount: fact.amount,
      currency: "RUB",
      accountId: fact.accountId,
      termsVersion: receipt.termsVersion,
      reference: fact.reference,
      confirmedBy: receipt.actorId,
      confirmedByName:
        fact.confirmedByName ??
        db.getById("users", receipt.actorId)?.full_name ??
        null,
      confirmedAt: receipt.createdAt,
      revokedAt: latest.action === "revoke_payment" ? latest.createdAt : null,
      revokedByName:
        latest.action === "revoke_payment"
          ? (latest.snapshot.manualPayment?.revokedByName ??
            db.getById("users", latest.actorId)?.full_name ??
            null)
          : null,
      revocationReason:
        latest.action === "revoke_payment" ? latest.reason : null,
    },
  };
}

export function canConfirmWorkPayment(db, actor, workflow) {
  return (
    actor.role !== "tenant" &&
    actor.role !== "worker" &&
    contextCan(db, actor, "billing.write", "tickets", workflow.ticketId) &&
    contextCan(db, actor, "finance.read", "tickets", workflow.ticketId)
  );
}

export function changeWorkPayment(
  db,
  actor,
  ticket,
  workflow,
  body,
  recordDecision,
) {
  requireContext(db, actor, "billing.write", "tickets", ticket.id);
  requireContext(db, actor, "finance.read", "tickets", ticket.id);
  if (!canConfirmWorkPayment(db, actor, workflow))
    throw businessError(
      "Подтверждение оплаты доступно ответственному за расчёты",
      403,
    );
  const reference = body.reason?.trim();
  if (!reference)
    throw businessError("Укажите основание подтверждения или отмены оплаты");
  const payment = workPaymentFor(db, workflow);
  if (body.action === "confirm_payment") {
    if (
      !workflow.paid ||
      !workflow.accountId ||
      workflow.amount <= 0 ||
      workflow.approvedVersion !== workflow.termsVersion
    )
      throw businessError(
        "Сначала согласуйте актуальную стоимость и выберите лицевой счёт",
        409,
      );
    if (payment.status === "confirmed")
      throw businessError("Оплата этих условий уже подтверждена", 409);
    const account = requiredRecord(db, "personal_accounts", workflow.accountId);
    if (account.leaseId !== ticket.lease_id)
      throw businessError("Лицевой счёт не соответствует договору заявки", 409);
    recordDecision(db, workflow, actor, body.action, reference, {
      amount: workflow.amount,
      accountId: account.id,
      reference,
      confirmedByName: actor.full_name,
    });
  } else {
    if (!["confirmed", "previous_terms"].includes(payment.status))
      throw businessError("Нет действующего подтверждения оплаты", 409);
    recordDecision(db, workflow, actor, body.action, reference, {
      confirmationId: payment.confirmation.id,
      revokedByName: actor.full_name,
    });
  }
}
