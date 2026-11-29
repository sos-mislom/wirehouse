import { fixture } from "./fixtures.mjs";
import { saveSource, saveAccount, saveExternalLink } from "../apps/api/src/domain/accounting.js";
import { saveEstimate, transitionEstimate } from "../apps/api/src/domain/estimates.js";
import { workflowFor, saveTerms, decideTicket } from "../apps/api/src/domain/ticket-workflow.js";

export function nativeActFixture() {
  const f = fixture();
  const source = saveSource(f.db, f.admin, null, { name: "Учёт аренды", environment: "test", active: true });
  for (const [entityType, externalId, localId] of [["properties", "native-property", f.property.id], ["units", "native-unit", f.unit.id], ["leases", "native-contract", f.lease.id]]) saveExternalLink(f.db, { sourceId: source.id, entityType, externalId, localId, version: 1 });
  const account = saveAccount(f.db, null, { sourceId: source.id, leaseId: f.lease.id, externalId: "native-account", number: "ЛС-101", status: "active", validFrom: f.lease.start_date, validTo: null });
  const tenantActor = f.db.getTenantPortalUser(f.tenant.id);
  const ticket = f.db.createTicket({ unitId: f.unit.id, tenantId: f.tenant.id, leaseId: f.lease.id, assignedTo: f.worker.id, createdBy: tenantActor.id, title: "Осмотр узла ввода", description: "Согласование и приёмка работы", category: "other", priority: "medium" });
  const current = () => workflowFor(f.db, ticket.id);
  f.db.transaction(() => saveTerms(f.db, f.manager, ticket.id, { updatedAt: current().updatedAt, paid: false, amount: 0, accountId: account.id, requireBeforePhoto: false, requireAfterPhoto: false }));
  const estimate = saveEstimate(f.db, f.manager, null, { propertyId: f.property.id, ticketId: ticket.id, contractorId: null, name: "Обслуживание узла ввода", version: 0, lines: [{ kind: "labor", catalogId: null, description: "Осмотр и обслуживание", unit: "усл", quantity: 1, unitPrice: 1500, vatRate: "0" }] });
  transitionEstimate(f.db, f.manager, estimate.id, "submit", { version: estimate.version });
  transitionEstimate(f.db, f.manager, estimate.id, "approve", { version: estimate.version });
  const action = (actor, action) => f.db.transaction(() => decideTicket(f.db, actor, ticket.id, { updatedAt: current().updatedAt, action, reason: "" }));
  action(tenantActor, "approve"); action(f.worker, "start");
  for (const item of f.db.getTicket(ticket.id).checklist_items) if (item.required) f.db.updateTicketChecklistItem(ticket.id, item.id, { completed: true, completedBy: f.worker.id });
  action(f.worker, "submit"); action(f.manager, "accept");
  const { act } = transitionEstimate(f.db, f.manager, estimate.id, "act", { version: estimate.version });
  const message = f.db.data.exchange_outbox.find(row => row.kind === "service_acts" && row.payload.actId === act.id);
  const proof = { actId: act.id, documentId: "native-posted-act", documentKind: "АР_НачислениеАренднойПлаты", number: "000000031", date: act.date, total: act.total, posted: true, contractId: "native-contract", unitId: "native-unit", registerRows: 1, accountingRows: 2 };
  return { ...f, source, account, ticket, estimate, act, message, proof };
}
