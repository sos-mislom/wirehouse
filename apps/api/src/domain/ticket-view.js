import { contextCan } from "./context-access.js";
import { workflowFor } from "./ticket-workflow.js";
import { canReviewRoutedTicket } from "./dispatch.js";
import { workPaymentFor, canConfirmWorkPayment } from "./work-payment.js";
import { ticketExecutionFor, ticketContactsFor } from "./ticket-details.js";
import {ticketSlaView} from "./ticket-sla.js";
import { ticketRoutingOptions } from "./ticket-routing.js";
import { canPlanTicketWork } from "./ticket-work-requirements.js";
export function presentTicket(db, actor, ticket, linkedAccountId, visibleCommentCount) {
  const financialAccess = contextCan(
    db,
    actor,
    "finance.read",
    "tickets",
    ticket.id,
  );
  return {
    ...ticket,
    slaDueAt:ticketSlaView(db,db.getById("tickets",ticket.id)).completion.dueAt,
    commentCount: visibleCommentCount ?? db.listTicketComments(ticket.id, actor).length,
    ...ticketExecutionFor(db, ticket.id),
    financialAccess,
    ...(linkedAccountId === null || (financialAccess && linkedAccountId !== undefined)
      ? { personalAccountId: linkedAccountId } : {}),
    workLogs: financialAccess
      ? ticket.workLogs
      : (ticket.workLogs ?? []).map(
          ({ cost, hourlyRate, materialCost, ...log }) => log,
        ),
  };
}
export function workflowView(db, actor, id) {
  const w = workflowFor(db, id),
    ticket = db.getById("tickets", id);
  const approve = Boolean(
    w.accountId &&
    contextCan(db, actor, "work.approve", "personal_accounts", w.accountId),
  );
  const financial =
    contextCan(db, actor, "finance.read", "tickets", id) || approve;
  return {
    location: { building: db.getById("units", ticket.unit_id)?.building || null },
    accountNumber: w.accountId && financial && contextCan(db, actor, "finance.read", "personal_accounts", w.accountId)
      ? db.getById("personal_accounts", w.accountId)?.number ?? null
      : null,
    routing: ticketRoutingOptions(db, actor, ticket, w),
    item: {
      ...w,
      teamName: w.teamId
        ? (db.getById("service_teams", w.teamId)?.name ?? null)
        : null,
      reviewerName: w.reviewerId
        ? (db.getById("users", w.reviewerId)?.full_name ?? null)
        : null,
      amount: financial ? w.amount : null,
      accountId: financial ? w.accountId : null,
    },
    payment: financial ? workPaymentFor(db, w) : null,
    execution: ticketExecutionFor(db, id),
    contacts: ticketContactsFor(db, actor, ticket, w),
    capabilities: {
      planWork: canPlanTicketWork(db, actor, ticket, w),
      approve,
      accept: canReviewRoutedTicket(db, actor, ticket, w),
      execute:
        actor.role !== "tenant" &&
        contextCan(db, actor, "tickets.write", "tickets", id) &&
        (actor.role !== "worker" || ticket.assigned_to === actor.id),
      terms:
        financial && contextCan(db, actor, "services.write", "tickets", id),
      payment: canConfirmWorkPayment(db, actor, w),
    },
    decisions: db.data.ticket_decisions
      .filter((d) => d.ticketId === id)
      .map(({ snapshot, ...d }) => ({
        ...d,
        reason:
          !financial && ["confirm_payment", "revoke_payment"].includes(d.action)
            ? ""
            : d.reason,
        actorName: db.getById("users", d.actorId)?.full_name ?? null,
      })),
  };
}
