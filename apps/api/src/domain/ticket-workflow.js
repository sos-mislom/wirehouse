import crypto from "node:crypto";
import {
  routeTicket,
  validateDispatchAssignment,
  canReviewRoutedTicket,
} from "./dispatch.js";
import { nextVersionTime } from "./version-time.js";
import { contextCan, requireContext } from "./context-access.js";
import { changeWorkPayment } from "./work-payment.js";
import {synchronizeTicketSla} from "./ticket-sla.js";
import { applyTicketRouting } from "./ticket-routing.js";
import {
  businessError,
  requiredRecord,
  enqueueExchange,
} from "./accounting.js";
const now = () => new Date().toISOString();
export function createTicketWorkflow(db, ticket) {
  const service = ticket.service_id
    ? db.getById("service_catalog", ticket.service_id)
    : null;
  const policy = ticket.ticket_type_snapshot;
  const paid = Boolean(service?.paid || policy?.paid),
    technical =
      !["billing", "lease", "other", "electrical"].includes(ticket.category) &&
      !ticket.maintenance_plan_id;
  const row = {
    teamId: null,
    reviewerId: null,
    ticketId: ticket.id,
    accountId: null,
    estimateId: null,
    paid,
    amount: paid ? (service?.basePrice ?? 0) : 0,
    requireBeforePhoto: ticket.maintenance_plan_id
      ? technical
      : (policy?.requireBeforePhoto ?? technical),
    requireAfterPhoto: ticket.maintenance_plan_id
      ? technical
      : (policy?.requireAfterPhoto ?? technical),
    termsVersion: 1,
    approvedVersion: null,
    resultVersion: 1,
    state: paid
      ? "awaiting_approval"
      : ticket.status === "in_progress"
        ? "in_progress"
        : ticket.assigned_to
          ? "assigned"
          : "registered",
    pauseReason: null,
    approvalBy: null,
    acceptanceBy: null,
    updatedAt: now(),
  };
  routeTicket(db, ticket, row);
  db.data.ticket_workflows.push(row);
  return row;
}
export function workflowFor(db, id) {
  requiredRecord(db, "tickets", id);
  const w = db.data.ticket_workflows.find((w) => w.ticketId === id);
  if (!w)
    throw businessError(
      "Для заявки отсутствует процесс. Проверьте миграцию",
      409,
    );
  return w;
}
function version(w, stamp) {
  if (!stamp || stamp !== w.updatedAt)
    throw businessError(
      "Заявка изменена. Обновите данные.",
      409,
      "VERSION_CONFLICT",
    );
}
function restoreDeclinedTicket(db, actor, ticket) {
  if (ticket.status === "rejected")
    db.updateTicket(ticket.id, {
      status: ticket.assigned_to ? "accepted" : "new",
      updatedBy: actor.id,
      reason: "Условия работы пересмотрены",
    });
}
function proof(db, w, phase) {
  return db.data.document_links.some(
    (l) =>
      l.entityType === "tickets" &&
      l.entityId === w.ticketId &&
      l.phase === phase &&
      l.revision === (phase === "before" ? w.termsVersion : w.resultVersion) &&
      db
        .getById("entity_documents", l.documentId)
        ?.mimeType?.startsWith("image/"),
  );
}
function decision(db, w, actor, action, reason = "", manualPayment = null) {
  db.data.ticket_decisions.push({
    id: crypto.randomUUID(),
    ticketId: w.ticketId,
    actorId: actor.id,
    action,
    reason,
    termsVersion: w.termsVersion,
    resultVersion: w.resultVersion,
    snapshot: {
      ...structuredClone(w),
      ...(manualPayment ? { manualPayment } : {}),
    },
    createdAt: now(),
  });
  w.updatedAt = nextVersionTime(w.updatedAt);
  synchronizeTicketSla(db,requiredRecord(db,"tickets",w.ticketId),w,{actor,action,reason});
}
function canExecute(db, actor, ticket) {
  requireContext(db, actor, "tickets.write", "tickets", ticket.id);
  if (
    actor.role === "tenant" ||
    (actor.role === "worker" && ticket.assigned_to !== actor.id)
  )
    throw businessError("Работу выполняет назначенный сотрудник", 403);
}
export function saveTerms(db, actor, ticketId, body) {
  const ticket = requiredRecord(db, "tickets", ticketId),
    w = workflowFor(db, ticketId);
  version(w, body.updatedAt);
  requireContext(db, actor, "services.write", "tickets", ticketId);
  requireContext(db, actor, "finance.read", "tickets", ticketId);
  if (ticket.maintenance_plan_id && (w.requireBeforePhoto && !body.requireBeforePhoto ||
      w.requireAfterPhoto && !body.requireAfterPhoto))
    throw businessError("Требования к фотографиям ППР определяет регламент", 409);
  if (
    !["registered", "assigned", "awaiting_approval", "rejected"].includes(
      w.state,
    )
  )
    throw businessError(
      "Условия выполняемой или завершенной работы менять нельзя",
      409,
    );
  const quote = publishedEstimate(db, ticketId);
  if (
    quote &&
    (body.paid !== Boolean(quote.total) || body.amount !== quote.total)
  )
    throw businessError(
      "Стоимость должна совпадать с опубликованной сметой",
      409,
    );
  if (body.accountId) {
    const account = requiredRecord(db, "personal_accounts", body.accountId);
    const today = now().slice(0, 10);
    if (
      account.leaseId !== ticket.lease_id ||
      account.status !== "active" ||
      account.validFrom > today ||
      (account.validTo && account.validTo < today) ||
      !requiredRecord(db, "accounting_sources", account.sourceId).active
    )
      throw businessError("Выберите действующий ЛС договора заявки");
  }
  Object.assign(w, {
    paid: body.paid,
    amount: body.amount,
    accountId: body.accountId,
    requireBeforePhoto: body.requireBeforePhoto,
    requireAfterPhoto: body.requireAfterPhoto,
    termsVersion: w.termsVersion + 1,
    approvedVersion: null,
    approvalBy: null,
    state: body.paid
      ? "awaiting_approval"
      : ticket.assigned_to
        ? "assigned"
        : "registered",
  });
  restoreDeclinedTicket(db, actor, ticket);
  decision(db, w, actor, "terms");
  return w;
}
export function guardTicketTransition(db, current, next, payload) {
  const w = workflowFor(db, current.id);
  const previousRoute = { teamId: w.teamId, reviewerId: w.reviewerId };
  let rerouted = false;
  if (
    next.category !== current.category ||
    next.property_id !== current.property_id ||
    next.ticket_type_id !== current.ticket_type_id
  ) {
    if (
      !["registered", "assigned", "awaiting_approval", "refused"].includes(
        w.state,
      )
    )
      throw businessError("Маршрут начатой работы изменять нельзя", 409);
    routeTicket(db, next, w, { validateAssignment: false });
    rerouted = true;
    if (
      next.ticket_type_id !== current.ticket_type_id &&
      next.ticket_type_snapshot
    ) {
      if (
        db.data.estimates.some(
          (row) =>
            row.ticketId === current.id &&
            ["submitted", "approved", "acted"].includes(row.status),
        )
      )
        throw businessError("Сначала пересмотрите опубликованную смету", 409);
      const service = next.service_id
          ? db.getById("service_catalog", next.service_id)
          : null,
        policy = next.ticket_type_snapshot,
        paid = Boolean(policy.paid || service?.paid);
      Object.assign(w, {
        paid,
        amount: paid ? (service?.basePrice ?? 0) : 0,
        requireBeforePhoto: policy.requireBeforePhoto,
        requireAfterPhoto: policy.requireAfterPhoto,
        termsVersion: w.termsVersion + 1,
        approvedVersion: null,
        approvalBy: null,
        state: paid
          ? "awaiting_approval"
          : next.assigned_to
            ? "assigned"
            : "registered",
        updatedAt: nextVersionTime(w.updatedAt),
      });
    }
  }
  applyTicketRouting(db, current, next, payload, w, previousRoute);
  if (rerouted || Object.hasOwn(payload, "dispatchTeamId") || Object.hasOwn(payload, "dispatchReviewerId") || next.assigned_to !== current.assigned_to)
    validateDispatchAssignment(db, next, w);
  const updatingActor = payload.updatedBy
    ? db.getById("users", payload.updatedBy)
    : null;
  if (w.state === "refused" && updatingActor?.role === "worker")
    throw businessError("После отказа задание переназначает диспетчер", 409);
  if (next.service_id !== current.service_id) {
    if (
      w.estimateId ||
      db.data.estimates.some(
        (e) =>
          e.ticketId === current.id &&
          ["submitted", "approved", "acted"].includes(e.status),
      )
    )
      throw businessError(
        "Услуга уже включена в условия сметы; измените смету до начала работ",
        409,
      );
    if (!["registered", "assigned", "awaiting_approval"].includes(w.state))
      throw businessError("Услугу выполняемой работы менять нельзя", 409);
    const service = next.service_id
      ? db.getById("service_catalog", next.service_id)
      : null;
    const paid = Boolean(service?.paid || next.ticket_type_snapshot?.paid);
    Object.assign(w, {
      paid,
      amount: paid ? (service?.basePrice ?? 0) : 0,
      termsVersion: w.termsVersion + 1,
      approvedVersion: null,
      approvalBy: null,
      state: paid
        ? "awaiting_approval"
        : next.assigned_to
          ? "assigned"
          : "registered",
      updatedAt: nextVersionTime(w.updatedAt),
    });
  }
  if (next.assigned_to !== current.assigned_to) {
    if (["registered", "assigned", "refused"].includes(w.state))
      w.state =
        w.paid && w.approvedVersion !== w.termsVersion
          ? "awaiting_approval"
          : next.assigned_to
            ? "assigned"
            : "registered";
    w.updatedAt = nextVersionTime(w.updatedAt);
  }
  if (
    (next.unit_id !== current.unit_id ||
      next.lease_id !== current.lease_id ||
      next.tenant_id !== current.tenant_id) &&
    (db.data.ticket_decisions.some((d) => d.ticketId === current.id) ||
      db.data.document_links.some(
        (l) => l.entityType === "tickets" && l.entityId === current.id,
      ))
  )
    throw businessError(
      "Контекст заявки с документами или решениями неизменяем",
      409,
    );
  if (current.status === next.status) return;
  const actor = payload.updatedBy
    ? db.getById("users", payload.updatedBy)
    : null;
  if (["in_progress", "completed", "resolved"].includes(next.status)) {
    if (w.paid) assertEstimateApproval(db, w);
    if (w.paid && (!w.accountId || w.approvedVersion !== w.termsVersion))
      throw businessError(
        "Сначала согласуйте актуальную стоимость работы",
        409,
      );
    if (w.requireBeforePhoto && !proof(db, w, "before"))
      throw businessError("Прикрепите фото до начала работ", 409);
  }
  if (
    ["completed", "resolved"].includes(next.status) &&
    w.state !== "in_progress"
  )
    throw businessError("Завершить можно только работу в исполнении", 409);
  if (
    ["completed", "resolved"].includes(next.status) &&
    w.requireAfterPhoto &&
    !proof(db, w, "after")
  )
    throw businessError("Прикрепите фото результата работ", 409);
  if (next.status === "closed" && w.state !== "accepted")
    throw businessError("Сначала получите приемку результата", 409);
  if (
    ["completed", "resolved", "closed"].includes(current.status) &&
    !["completed", "resolved", "closed"].includes(next.status)
  ) {
    if (
      !actor ||
      !contextCan(db, actor, "tickets.accept", "tickets", current.id) ||
      !payload.reopenReason?.trim()
    )
      throw businessError(
        "Возврат результата требует права приемки и причины",
        403,
      );
    if (db.data.service_acts.some((a) => a.ticketId === current.id))
      throw businessError(
        "По заявке выпущен акт. Дополнительную работу оформите новой заявкой",
        409,
      );
    const previousResultVersion = w.resultVersion;
    w.resultVersion++;
    if (w.accountId) {
      const account = requiredRecord(db, "personal_accounts", w.accountId);
      enqueueExchange(
        db,
        account.sourceId,
        "work_reopened",
        `work-reopened-${current.id}-${w.resultVersion}`,
        {
          schemaVersion: 1,
          ticketId: current.id,
          accountExternalId: account.externalId,
          previousResultVersion,
          resultVersion: w.resultVersion,
          reason: payload.reopenReason,
        },
      );
    }
    w.acceptanceBy = null;
  }
  if (next.status === "in_progress") {
    w.state = "in_progress";
    w.pauseReason = null;
  } else if (["completed", "resolved"].includes(next.status))
    w.state = "awaiting_acceptance";
  else if (next.status === "closed") w.state = "closed";
  else if (next.status === "rejected") w.state = "rejected";
  else if (["waiting_tenant","deferred"].includes(next.status)) {
    w.state = "paused";
    w.pauseReason = payload.reason ?? "Ожидание ответа";
  } else
    w.state =
      w.paid && w.approvedVersion !== w.termsVersion
        ? "awaiting_approval"
        : next.assigned_to
          ? "assigned"
          : "registered";
  w.updatedAt = nextVersionTime(w.updatedAt);
}
export function decideTicket(db, actor, ticketId, body) {
  const ticket = requiredRecord(db, "tickets", ticketId),
    w = workflowFor(db, ticketId);
  version(w, body.updatedAt);
  const action = body.action;
  if (["confirm_payment", "revoke_payment"].includes(action)) {
    changeWorkPayment(db, actor, ticket, w, body, decision);
    return w;
  }
  if (["approve", "decline"].includes(action)) {
    if (w.state !== "awaiting_approval" || !w.paid || !w.accountId)
      throw businessError(
        "Работа не ожидает согласования или не выбран ЛС",
        409,
      );
    requireContext(db, actor, "work.approve", "personal_accounts", w.accountId);
    const quote = publishedEstimate(db, ticketId);
    if (
      action === "approve" &&
      quote &&
      (!["approved", "acted"].includes(quote.status) ||
        quote.total !== w.amount)
    )
      throw businessError("Сначала утвердите актуальную смету", 409);
    if (action === "approve") {
      w.approvedVersion = w.termsVersion;
      w.approvalBy = actor.id;
      w.state =
        ticket.status === "in_progress"
          ? "in_progress"
          : ticket.assigned_to
            ? "assigned"
            : "registered";
    } else {
      w.state = "rejected";
      db.updateTicket(ticketId, {
        status: "rejected",
        reason: body.reason,
        updatedBy: actor.id,
      });
    }
  } else if (["accept", "return"].includes(action)) {
    if (w.state !== "awaiting_acceptance")
      throw businessError("Результат не передан на приемку", 409);
    requireContext(db, actor, "tickets.accept", "tickets", ticketId);
    if (!canReviewRoutedTicket(db, actor, ticket, w))
      throw businessError("Результат принимает назначенный ответственный", 403);
    if (action === "accept") {
      w.state = "accepted";
      w.acceptanceBy = actor.id;
      if (w.accountId) {
        const account = requiredRecord(db, "personal_accounts", w.accountId);
        enqueueExchange(
          db,
          account.sourceId,
          "work_results",
          `work-result-${ticketId}-${w.resultVersion}`,
          {
            schemaVersion: 1,
            ticketId,
            number: ticket.number,
            accountExternalId: account.externalId,
            termsVersion: w.termsVersion,
            resultVersion: w.resultVersion,
            amount: w.amount,
            acceptedBy: actor.id,
            acceptedAt: now(),
          },
        );
      }
    } else {
      db.updateTicket(ticketId, {
        status: "in_progress",
        reopenReason: body.reason,
        updatedBy: actor.id,
      });
    }
  } else {
    canExecute(db, actor, ticket);
    if(action==="acknowledge") {
      if(["closed","rejected"].includes(w.state))throw businessError("Заявка уже завершена",409);
    } else if (action === "refuse") {
      if (
        !["registered", "assigned", "awaiting_approval"].includes(w.state) ||
        ticket.assigned_to !== actor.id ||
        !body.reason?.trim()
      )
        throw businessError(
          "Назначенный исполнитель может отказаться до начала работы с указанием причины",
          409,
        );
      db.updateTicket(ticketId, {
        status: "deferred",
        reason: body.reason,
        updatedBy: actor.id,
      });
      w.state = "refused";
      w.pauseReason = body.reason;
    } else if (action === "start" || action === "resume") {
      if (
        !(
          action === "resume" ? ["paused"] : ["registered", "assigned"]
        ).includes(w.state)
      )
        throw businessError("Работу сейчас нельзя начать", 409);
      if (w.paid && (!w.accountId || w.approvedVersion !== w.termsVersion))
        throw businessError(
          "Сначала согласуйте актуальную стоимость работы",
          409,
        );
      if (w.paid) assertEstimateApproval(db, w);
      if (w.requireBeforePhoto && !proof(db, w, "before"))
        throw businessError("Прикрепите фото до начала работ", 409);
      db.updateTicket(ticketId, { status: "in_progress", updatedBy: actor.id });
      w.state = "in_progress";
      w.pauseReason = null;
    } else if (action === "pause") {
      if(!body.reason?.trim())throw businessError("Укажите причину приостановки",400,"PAUSE_REASON_REQUIRED");
      if (w.state !== "in_progress")
        throw businessError("Приостановить можно работу в исполнении", 409);
      w.state = "paused";
      w.pauseReason = body.reason;
    } else if (action === "submit") {
      if (w.state !== "in_progress")
        throw businessError("Сначала начните работу", 409);
      db.updateTicket(ticketId, { status: "completed", updatedBy: actor.id });
    } else if (action === "close") {
      if (w.state !== "accepted")
        throw businessError("Нет приемки результата", 409);
      db.updateTicket(ticketId, { status: "closed", updatedBy: actor.id });
    }
  }
  decision(db, w, actor, action, body.reason);
  return w;
}

export function publishedEstimate(db, ticketId) {
  const w = workflowFor(db, ticketId);
  if (!w.estimateId) {
    if (
      db.data.estimates.some(
        (e) =>
          e.ticketId === ticketId &&
          ["submitted", "approved", "acted"].includes(e.status),
      )
    )
      throw businessError(
        "Не выбрана актуальная смета. Передайте выбранный вариант на согласование заново",
        409,
      );
    return null;
  }
  const row = requiredRecord(db, "estimates", w.estimateId);
  if (row.ticketId !== ticketId)
    throw businessError("Смета другой заявки", 409);
  return row;
}
function assertEstimateApproval(db, w) {
  const quote = publishedEstimate(db, w.ticketId);
  if (
    quote &&
    (!["approved", "acted"].includes(quote.status) || quote.total !== w.amount)
  )
    throw businessError(
      "Актуальная смета не утверждена или ее стоимость изменилась",
      409,
    );
}
export function publishEstimateTerms(db, actor, estimate) {
  const w = workflowFor(db, estimate.ticketId);
  requireContext(db, actor, "estimates.write", "tickets", estimate.ticketId);
  requireContext(db, actor, "finance.read", "tickets", estimate.ticketId);
  if (
    !["registered", "assigned", "awaiting_approval", "rejected"].includes(
      w.state,
    )
  )
    throw businessError(
      "Смету передают до начала работ. Для дополнительной работы создайте новую заявку",
      409,
    );
  Object.assign(w, {
    estimateId: estimate.id,
    paid: estimate.total > 0,
    amount: estimate.total,
    termsVersion: w.termsVersion + 1,
    approvedVersion: null,
    approvalBy: null,
    state:
      estimate.total > 0
        ? "awaiting_approval"
        : requiredRecord(db, "tickets", estimate.ticketId).assigned_to
          ? "assigned"
          : "registered",
  });
  restoreDeclinedTicket(
    db,
    actor,
    requiredRecord(db, "tickets", estimate.ticketId),
  );
  decision(
    db,
    w,
    actor,
    "estimate_submitted",
    `Смета ${estimate.name}, версия ${estimate.version}`,
  );
}
