import crypto from "node:crypto";
import { parseDto } from "../http/body.js";
import { contextCan, requireContext } from "./context-access.js";
import { businessError, requiredRecord, stableJson } from "./accounting.js";
import { canReadDocument } from "./documents.js";
import { canReadHandover } from "./handover-access.js";
export { canReadHandover } from "./handover-access.js";
import { nextVersionTime } from "./version-time.js";
import { validateTicketLinks } from "../operations.js";
import { handoverDefectTicket } from "../../../../packages/contracts/src/handover.ts";
import { handoverCreate, handoverUpdate, handoverChecklist, handoverTransition, handoverDefectCreate, handoverDefectUpdate, handoverDefectTransition } from "../../../../packages/contracts/src/handover.ts";

const now = () => new Date().toISOString();
const digest = value => crypto.createHash("sha256").update(stableJson(value)).digest("hex");
const rows = (db, table) => db.data[table] ?? [];
function initialize(db) {
  for (const name of ["handover_inspections", "handover_defects", "handover_documents", "handover_events"]) db.data[name] ??= [];
}
const deny = (message = "Нет доступа к осмотру") => { throw businessError(message, 403, "HANDOVER_FORBIDDEN"); };
function requireWrite(db, actor, row) {
  if (!["admin", "manager"].includes(actor?.role)) deny("Осмотр ведёт управляющий");
  requireContext(db, actor, "portfolio.write", "units", row.unitId);
  requireContext(db, actor, "workspace.read", "leases", row.leaseId);
}
function current(db, actor, id, revision, mutable = true) {
  const row = requiredRecord(db, "handover_inspections", id);
  requireWrite(db, actor, row);
  if (row.revision !== revision) throw businessError("Осмотр изменился. Обновите данные", 409, "VERSION_CONFLICT");
  if (mutable && ["act_signed", "keys_transferred"].includes(row.status)) throw businessError("Подписанный осмотр нельзя изменять", 409, "HANDOVER_LOCKED");
  return row;
}
function validateParticipants(db, inspection, ids) {
  for (const id of ids) {
    const user = db.getById("users", id);
    if (!user || user.is_active !== 1 || !contextCan(db, user, "workspace.read", "units", inspection.unitId) || !contextCan(db, user, "workspace.read", "leases", inspection.leaseId))
      throw businessError("Участник не имеет действующего доступа к помещению и договору", 400, "HANDOVER_PARTICIPANT_SCOPE");
  }
}
function validateResponsible(db, inspection, id) {
  if (!id) return;
  const user = db.getById("users", id);
  if (!user || !["admin", "manager", "worker"].includes(user.role) || user.is_active !== 1 || !contextCan(db, user, "workspace.read", "units", inspection.unitId))
    throw businessError("Ответственный недоступен на объекте", 400, "HANDOVER_RESPONSIBLE_SCOPE");
}
export function handoverCandidates(db, actor, unitId, leaseId) {
  if (!unitId || !leaseId) throw businessError("Выберите помещение и договор", 400, "HANDOVER_CONTEXT_REQUIRED");
  requireWrite(db, actor, { unitId, leaseId });
  if (requiredRecord(db, "leases", leaseId).unit_id !== unitId)
    throw businessError("Договор относится к другому помещению", 409, "HANDOVER_LEASE_SCOPE");
  const items = [];
  for (const user of db.data.users) {
    if (user.is_active !== 1 || !contextCan(db, user, "workspace.read", "units", unitId)) continue;
    const participant = contextCan(db, user, "workspace.read", "leases", leaseId);
    const responsible = ["admin", "manager", "worker"].includes(user.role);
    if (participant || responsible) items.push({ id: user.id, name: user.full_name, participant, responsible });
  }
  return { items: items.sort((a, b) => a.name.localeCompare(b.name, "ru") || a.id.localeCompare(b.id)) };
}
function occurred(value, minimum = null) {
  if (Date.parse(value) > Date.now() + 300000 || minimum && Date.parse(value) < Date.parse(minimum))
    throw businessError("Проверьте время зафиксированного события", 400, "HANDOVER_EVENT_TIME");
  return value;
}
function event(db, actor, inspection, type, reason, changes = {}, defectId = null, occurredAt = now()) {
  inspection.revision++;
  inspection.updatedAt = nextVersionTime(inspection.updatedAt);
  const item = { id: crypto.randomUUID(), inspectionId: inspection.id, defectId, actorId: actor.id, actorName: actor.full_name, type, reason,
    revision: inspection.revision, changes: structuredClone(changes), occurredAt, createdAt: inspection.updatedAt };
  db.data.handover_events.push(item);
  db.audit(actor, type, "handover_inspections", inspection.id, { revision: inspection.revision, defectId, ...changes, reason });
  return item;
}
function validateChecklist(db, inspection) {
  const defects = rows(db, "handover_defects").filter(item => item.inspectionId === inspection.id);
  if (inspection.checklist.some(item => item.required && !item.result))
    throw businessError("Заполните обязательные пункты осмотра", 409, "HANDOVER_CHECKLIST_INCOMPLETE");
  if (inspection.checklist.some(item => item.result === "defect" && !defects.some(defect => defect.checklistItemId === item.id)))
    throw businessError("Для отмеченного замечания добавьте дефект", 409, "HANDOVER_DEFECT_REQUIRED");
}
function pinDocument(db, actor, inspection, input, purpose, defectId = null) {
  const doc = requiredRecord(db, "entity_documents", input.documentId);
  if (!canReadDocument(db, actor, doc.id)) deny("Документ недоступен");
  if ((doc.version ?? 1) !== input.version) throw businessError("Версия документа изменилась", 409, "HANDOVER_DOCUMENT_VERSION");
  const contextual = db.data.document_links.some(link => link.documentId === doc.id &&
    (link.entityType === "leases" && link.entityId === inspection.leaseId || purpose === "photo" && link.entityType === "units" && link.entityId === inspection.unitId));
  if (!contextual || doc.propertyId !== inspection.propertyId)
    throw businessError("Документ должен относиться к тому же помещению и договору", 409, "HANDOVER_DOCUMENT_SCOPE");
  if (purpose === "photo" && (doc.category !== "photo" || !doc.mimeType.startsWith("image/")) || purpose === "act" && doc.category !== "act")
    throw businessError("Выберите документ нужного вида", 400, "HANDOVER_DOCUMENT_KIND");
  const prior = db.data.handover_documents.find(item => item.inspectionId === inspection.id && item.defectId === defectId && item.documentId === doc.id && item.documentVersion === input.version && item.purpose === purpose);
  if (prior) return prior;
  const snapshot = { documentId: doc.id, version: doc.version ?? 1, name: doc.name, source: doc.source ?? "site", sourceId: doc.sourceId ?? null, sourceVersion: doc.sourceVersion ?? null, sha256: doc.sha256 ?? null };
  const link = { id: crypto.randomUUID(), inspectionId: inspection.id, defectId, documentId: doc.id, documentVersion: input.version, purpose, snapshot, linkedBy: actor.id, createdAt: now() };
  db.data.handover_documents.push(link);
  return link;
}
export function handoverDetails(db, actor, id) {
  const inspection = db.getById("handover_inspections", id);
  if (!canReadHandover(db, actor, inspection)) deny();
  const { requestHash, requestId, actSnapshot, ...publicRow } = inspection;
  const documents = rows(db, "handover_documents").filter(item => item.inspectionId === id && canReadDocument(db, actor, item.documentId));
  const visibleTicket = ticketId => {
    const ticket = ticketId && db.getById("tickets", ticketId);
    return ticket && (actor.role !== "worker" || ticket.assigned_to === actor.id) &&
      contextCan(db, actor, "workspace.read", "tickets", ticket.id) ? ticket : null;
  };
  const defects = rows(db, "handover_defects").filter(item => item.inspectionId === id).map(({ requestHash, requestId, ...item }) => {
    const ticket = visibleTicket(item.ticketId);
    return { ...item, ticketId: ticket?.id ?? null, ticketNumber: ticket?.number ?? null, documents: documents.filter(link => link.defectId === item.id) };
  });
  const history = rows(db, "handover_events").filter(item => item.inspectionId === id).sort((a, b) => a.revision - b.revision)
    .map(item => item.changes?.ticketId && !visibleTicket(item.changes.ticketId) ? { ...item, changes: { ...item.changes, ticketId: null } } : item);
  return { ...publicRow, actRecorded: Boolean(actSnapshot), actSnapshot: actSnapshot && canReadDocument(db, actor, actSnapshot.documentId) ? structuredClone(actSnapshot) : null,
    participants: inspection.participantIds.map(userId => ({ userId, name: db.getById("users", userId)?.full_name ?? "Участник" })),
    defects, documents, history };
}
export function handoversWorkspace(db, actor, input = {}) {
  const limit = Number(input.limit ?? 50), offset = Number(input.offset ?? 0);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    throw businessError("Проверьте размер страницы", 400);
  const available = rows(db, "handover_inspections").filter(row => canReadHandover(db, actor, row) && (!input.unitId || row.unitId === input.unitId) && (!input.leaseId || row.leaseId === input.leaseId) && (!input.status || row.status === input.status)).sort((a, b) => a.plannedAt.localeCompare(b.plannedAt) || a.id.localeCompare(b.id));
  const page = available.slice(offset, offset + limit);
  const openDefects = new Map(page.map(row => [row.id, 0]));
  for (const defect of rows(db, "handover_defects")) {
    if (defect.status !== "verified" && openDefects.has(defect.inspectionId))
      openDefects.set(defect.inspectionId, openDefects.get(defect.inspectionId) + 1);
  }
  return { total: available.length, offset, limit, items: page.map(row => {
    const { requestHash, requestId, actSnapshot, checklist, ...item } = row;
    return { ...item, actRecorded: Boolean(actSnapshot), defectCount: openDefects.get(row.id) };
  }) };
}
export function createHandover(db, actor, input) {
  const body = parseDto(handoverCreate, input), unit = requiredRecord(db, "units", body.unitId), lease = requiredRecord(db, "leases", body.leaseId);
  if (lease.unit_id !== unit.id) throw businessError("Договор относится к другому помещению", 409, "HANDOVER_LEASE_SCOPE");
  const scope = { unitId: unit.id, leaseId: lease.id }; requireWrite(db, actor, scope); validateParticipants(db, scope, body.participantIds);
  const previous = rows(db, "handover_inspections").find(row => row.createdBy === actor.id && row.requestId === body.requestId);
  if (previous) {
    if (previous.requestHash !== digest(body)) throw businessError("Ключ создания повторён с другим содержимым", 409, "HANDOVER_REPLAY_CONFLICT");
    return handoverDetails(db, actor, previous.id);
  }
  return db.transaction(() => {
    initialize(db); const stamp = now();
    const row = { id: crypto.randomUUID(), propertyId: unit.property_id, unitId: unit.id, leaseId: lease.id, title: body.title, status: "planned", createdBy: actor.id,
      requestId: body.requestId, requestHash: digest(body), revision: 0, participantIds: body.participantIds,
      checklist: body.checklist.map(item => ({ ...item, id: crypto.randomUUID(), result: null, comment: "" })), actSnapshot: null,
      plannedAt: body.plannedAt, inspectedAt: null, correctedAt: null, signedAt: null, signedBy: null, keysTransferredAt: null, keysTransferredBy: null, keysComment: null, createdAt: stamp, updatedAt: stamp };
    db.data.handover_inspections.push(row); event(db, actor, row, "handover_planned", "Осмотр назначен", { plannedAt: body.plannedAt });
    return handoverDetails(db, actor, row.id);
  });
}
export function updateHandover(db, actor, id, input) {
  const body = parseDto(handoverUpdate, input), row = current(db, actor, id, body.revision);
  if (row.status !== "planned") throw businessError("Планирование уже завершено", 409, "HANDOVER_STATE");
  validateParticipants(db, row, body.participantIds);
  return db.transaction(() => {
    const previousPlannedAt = row.plannedAt;
    Object.assign(row, { title: body.title, plannedAt: body.plannedAt, participantIds: body.participantIds });
    event(db, actor, row, "handover_rescheduled", body.reason, { previousPlannedAt, plannedAt: body.plannedAt });
    return handoverDetails(db, actor, id);
  });
}
export function answerHandoverChecklist(db, actor, id, input) {
  const body = parseDto(handoverChecklist, input), row = current(db, actor, id, body.revision);
  for (const answer of body.answers) if (!row.checklist.some(item => item.id === answer.id)) throw businessError("Пункт не относится к осмотру", 400, "HANDOVER_CHECKLIST_SCOPE");
  return db.transaction(() => {
    for (const answer of body.answers) Object.assign(row.checklist.find(item => item.id === answer.id), { result: answer.result, comment: answer.comment });
    if (row.status === "corrected") {
      row.status = rows(db, "handover_defects").some(item => item.inspectionId === id && item.status !== "verified") ? "defects" : "inspected";
      row.correctedAt = null;
    }
    event(db, actor, row, "handover_checklist_updated", body.reason, { itemIds: body.answers.map(item => item.id) });
    return handoverDetails(db, actor, id);
  });
}
export function transitionHandover(db, actor, id, input) {
  const body = parseDto(handoverTransition, input), row = current(db, actor, id, body.revision, body.action !== "transfer_keys");
  const at = occurred(body.occurredAt, row.inspectedAt), before = row.status;
  return db.transaction(() => {
    if (body.action === "inspect") {
      if (row.status !== "planned") throw businessError("Осмотр уже зафиксирован", 409, "HANDOVER_STATE");
      validateChecklist(db, row); row.status = "inspected"; row.inspectedAt = at;
    } else if (body.action === "correct") {
      if (!["inspected", "defects"].includes(row.status)) throw businessError("Сначала завершите осмотр", 409, "HANDOVER_STATE");
      validateChecklist(db, row);
      if (rows(db, "handover_defects").some(item => item.inspectionId === id && item.status !== "verified")) throw businessError("Проверьте устранение всех замечаний", 409, "HANDOVER_DEFECTS_OPEN");
      row.status = "corrected"; row.correctedAt = at;
    } else if (body.action === "sign_act") {
      if (row.status !== "corrected") throw businessError("Сначала подтвердите устранение замечаний", 409, "HANDOVER_STATE");
      validateChecklist(db, row);
      if (rows(db, "handover_defects").some(item => item.inspectionId === id && item.status !== "verified")) throw businessError("Проверьте устранение всех замечаний", 409, "HANDOVER_DEFECTS_OPEN");
      const link = pinDocument(db, actor, row, body.document, "act");
      row.status = "act_signed"; row.actSnapshot = structuredClone(link.snapshot); row.signedAt = occurred(at, row.correctedAt); row.signedBy = actor.id;
    } else {
      if (row.status !== "act_signed") throw businessError("Сначала зафиксируйте подписание акта", 409, "HANDOVER_STATE");
      row.status = "keys_transferred"; row.keysTransferredAt = occurred(at, row.signedAt); row.keysTransferredBy = actor.id; row.keysComment = body.comment;
    }
    event(db, actor, row, "handover_" + body.action, body.reason, { fromStatus: before, toStatus: row.status }, null, at);
    if (body.action === "inspect" && rows(db, "handover_defects").some(item => item.inspectionId === id && item.status !== "verified")) {
      row.status = "defects"; event(db, actor, row, "handover_defects_recorded", "Зафиксированы замечания осмотра", { fromStatus: "inspected", toStatus: "defects" }, null, at);
    }
    return handoverDetails(db, actor, id);
  });
}
export function createHandoverDefect(db, actor, id, input) {
  const body = parseDto(handoverDefectCreate, input), inspection = requiredRecord(db, "handover_inspections", id);
  requireWrite(db, actor, inspection);
  const previous = rows(db, "handover_defects").find(row => row.inspectionId === id && row.createdBy === actor.id && row.requestId === body.requestId);
  if (previous) {
    if (previous.requestHash !== digest(body)) throw businessError("Ключ дефекта повторён с другим содержимым", 409, "HANDOVER_REPLAY_CONFLICT");
    return handoverDetails(db, actor, id);
  }
  current(db, actor, id, body.revision); validateResponsible(db, inspection, body.responsibleId);
  if (body.checklistItemId && !inspection.checklist.some(item => item.id === body.checklistItemId)) throw businessError("Пункт не относится к осмотру", 400, "HANDOVER_CHECKLIST_SCOPE");
  return db.transaction(() => {
    const stamp = now(), row = { id: crypto.randomUUID(), inspectionId: id, title: body.title, description: body.description, checklistItemId: body.checklistItemId, status: "open", responsibleId: body.responsibleId, ticketId: null,
      createdBy: actor.id, requestId: body.requestId, requestHash: digest(body), dueAt: body.dueAt, resolvedAt: null, resolvedBy: null, verifiedAt: null, verifiedBy: null, createdAt: stamp, updatedAt: stamp };
    db.data.handover_defects.push(row);
    for (const document of body.documents) pinDocument(db, actor, inspection, document, "photo", row.id);
    if (inspection.status !== "planned") { inspection.status = "defects"; inspection.correctedAt = null; }
    event(db, actor, inspection, "handover_defect_created", "Замечание зафиксировано", { title: row.title }, row.id);
    return handoverDetails(db, actor, id);
  });
}
export function updateHandoverDefect(db, actor, id, defectId, input) {
  const body = parseDto(handoverDefectUpdate, input), inspection = current(db, actor, id, body.revision), row = requiredRecord(db, "handover_defects", defectId);
  if (row.inspectionId !== id) throw businessError("Замечание другого осмотра", 404, "HANDOVER_DEFECT_SCOPE");
  if (row.status === "verified") throw businessError("Для изменения проверенного замечания сначала откройте его повторно", 409, "HANDOVER_DEFECT_VERIFIED");
  validateResponsible(db, inspection, body.responsibleId);
  if (row.ticketId && body.ticketId !== row.ticketId)
    requireContext(db, actor, "tickets.write", "tickets", row.ticketId);
  if (body.ticketId && body.ticketId !== row.ticketId) {
    const ticket = requiredRecord(db, "tickets", body.ticketId);
    requireContext(db, actor, "tickets.write", "tickets", ticket.id);
    if (ticket.unit_id !== inspection.unitId || ticket.lease_id !== inspection.leaseId) throw businessError("Заявка относится к другому помещению или договору", 409, "HANDOVER_TICKET_SCOPE");
  }
  return db.transaction(() => {
    for (const document of body.documents) pinDocument(db, actor, inspection, document, "photo", defectId);
    Object.assign(row, { title: body.title, description: body.description, responsibleId: body.responsibleId, dueAt: body.dueAt, ticketId: body.ticketId, updatedAt: nextVersionTime(row.updatedAt) });
    event(db, actor, inspection, "handover_defect_updated", body.reason, { responsibleId: row.responsibleId, dueAt: row.dueAt, ticketId: row.ticketId }, defectId);
    return handoverDetails(db, actor, id);
  });
}
export function openHandoverTicket(db, actor, id, defectId, input) {
  const body = parseDto(handoverDefectTicket, input);
  const inspection = current(db, actor, id, body.revision);
  requireContext(db, actor, "tickets.write", "units", inspection.unitId);
  requireContext(db, actor, "tickets.write", "leases", inspection.leaseId);
  const defect = requiredRecord(db, "handover_defects", defectId);
  if (defect.inspectionId !== id) throw businessError("Замечание другого осмотра", 404, "HANDOVER_DEFECT_SCOPE");
  if (defect.ticketId || defect.status !== "open") throw businessError("Заявку можно создать для открытого замечания без заявки", 409, "HANDOVER_DEFECT_STATE");
  const payload = {
    unitId: inspection.unitId, leaseId: inspection.leaseId, createdBy: actor.id,
    title: defect.title, description: defect.description || defect.title,
    category: "damage", priority: "medium", reason: body.reason,
    assignedTo: defect.responsibleId, sourceChannel: "web",
  };
  validateResponsible(db, inspection, defect.responsibleId);
  validateTicketLinks(db, actor, payload);
  return db.transaction(() => {
    const ticket = db.createTicket(payload);
    defect.ticketId = ticket.id;
    defect.updatedAt = nextVersionTime(defect.updatedAt);
    event(db, actor, inspection, "handover_defect_ticket_created", body.reason, { ticketId: ticket.id }, defectId);
    return handoverDetails(db, actor, id);
  });
}
export function transitionHandoverDefect(db, actor, id, defectId, input) {
  const body = parseDto(handoverDefectTransition, input), inspection = current(db, actor, id, body.revision), row = requiredRecord(db, "handover_defects", defectId);
  if (row.inspectionId !== id) throw businessError("Замечание другого осмотра", 404, "HANDOVER_DEFECT_SCOPE");
  const at = occurred(body.occurredAt, row.createdAt);
  return db.transaction(() => {
    const previousStatus = row.status;
    if (body.action === "resolve") {
      if (row.status !== "open") throw businessError("Замечание уже устранено", 409, "HANDOVER_DEFECT_STATE");
      row.status = "resolved"; row.resolvedAt = at; row.resolvedBy = actor.id;
    } else if (body.action === "verify") {
      if (row.status !== "resolved") throw businessError("Сначала зафиксируйте устранение", 409, "HANDOVER_DEFECT_STATE");
      row.status = "verified"; row.verifiedAt = occurred(at, row.resolvedAt); row.verifiedBy = actor.id;
    } else {
      if (row.status === "open") throw businessError("Замечание уже открыто", 409, "HANDOVER_DEFECT_STATE");
      row.status = "open"; row.resolvedAt = null; row.resolvedBy = null; row.verifiedAt = null; row.verifiedBy = null;
      if (inspection.status !== "planned") inspection.status = "defects"; inspection.correctedAt = null;
    }
    row.updatedAt = nextVersionTime(row.updatedAt);
    event(db, actor, inspection, "handover_defect_" + body.action, body.reason, { fromStatus: previousStatus, toStatus: row.status }, defectId, at);
    return handoverDetails(db, actor, id);
  });
}
export async function notifyHandover(db, actor, inspection) {
  if (!["planned", "corrected"].includes(inspection.status)) return;
  const ready = inspection.status === "corrected";
  // The generic dispatcher creates a push job even for an in_app channel list.
  // This new backend-only flow deliberately writes only existing inbox receipts.
  const recipients = db.listUsers().filter(user => user.is_active === 1 && user.id !== actor.id && canReadHandover(db, user, inspection) && (inspection.participantIds.includes(user.id) || ["admin", "manager"].includes(user.role)));
  return db.createNotification({
    type: ready ? "handover_ready" : "handover_scheduled", title: ready ? "Помещение готово к передаче" : "Назначен осмотр помещения",
    message: ready ? "Замечания осмотра проверены." : `Время осмотра: ${inspection.plannedAt}`,
    entityType: "lease", entityId: inspection.leaseId, propertyId: inspection.propertyId,
    createdBy: actor.id, dedupeKey: `handover:${inspection.id}:${inspection.revision}:${inspection.status}`,
    deliveries: recipients.map(user => ({ userId: user.id, channel: "in_app", status: "delivered" })),
  });
}
