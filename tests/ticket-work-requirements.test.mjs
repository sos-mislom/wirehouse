import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { ensureTicketTypes, resolveNewTicketType } from "../apps/api/src/domain/ticket-catalog.js";
import { decideTicket } from "../apps/api/src/domain/ticket-workflow.js";
import { canPlanTicketWork, saveTicketWorkRequirements } from "../apps/api/src/domain/ticket-work-requirements.js";
import { ticketUpdate } from "../packages/contracts/src/requests.ts";

function prepare(t) {
  const f = fixture();
  t.after(f.cleanup);
  const created = f.db.createTicket({ unitId: f.unit.id, tenantId: f.tenant.id, category: "electrical",
    priority: "medium", title: "Нет электричества", description: "В помещении пропало питание",
    assignedTo: f.worker.id, createdBy: f.manager.id });
  const ticket = () => f.db.getById("tickets", created.id);
  const workflow = () => f.db.data.ticket_workflows.find(w => w.ticketId === created.id);
  const update = (patch, actor = f.manager) => {
    const body = ticketUpdate.parse({ updatedAt: ticket().updated_at, reason: "Уточнили задачу с заявителем",
      workRequirements: { workflowUpdatedAt: workflow().updatedAt, requireBeforePhoto: workflow().requireBeforePhoto,
        requireAfterPhoto: workflow().requireAfterPhoto, items: ticket().checklist_items.map(({id, label}) => ({id, label})),
        ...patch } });
    return saveTicketWorkRequirements(f.db, actor, created.id, body);
  };
  const decide = action => f.db.transaction(() =>
    decideTicket(f.db, f.worker, created.id, { action, updatedAt: workflow().updatedAt }));
  return { ...f, ticket, workflow, update, decide };
}
test("A general outage can be started and submitted without a made-up repair checklist or photos", t => {
  const f = prepare(t);
  assert.deepEqual(f.ticket().checklist_items, []);
  assert.equal(f.workflow().requireBeforePhoto, false);
  assert.equal(f.workflow().requireAfterPhoto, false);
  f.decide("start");
  f.decide("submit");
  assert.equal(f.workflow().state, "awaiting_acceptance");
  assert.throws(() => f.update({requireAfterPhoto: true}), /результатом/);
});
test("Old factory defaults apply to fresh work only; individually configured types and historical snapshots survive", t => {
  const f = prepare(t);
  const inputs = { unitId: f.unit.id, category: "electrical", description: "Заявка на ремонт" };
  const builtin = ensureTicketTypes(f.db, f.property.id).find(r => r.baseCategory === "electrical");
  const old = ["Обесточить участок", "Проверить щит/автомат", "Устранить неисправность", "Проверить нагрузку", "Фото результата"];
  Object.assign(builtin, {checklist: old, requireBeforePhoto: true, requireAfterPhoto: true});
  const historical = structuredClone(builtin);
  f.ticket().ticket_type_snapshot = historical;
  assert.deepEqual(resolveNewTicketType(f.db, inputs).snapshot.checklist, []);
  assert.equal(resolveNewTicketType(f.db, inputs).snapshot.requireBeforePhoto, false);
  assert.deepEqual(historical.checklist, old);
  assert.equal(historical.requireBeforePhoto, true);
  builtin.version++;
  assert.deepEqual(resolveNewTicketType(f.db, inputs).snapshot.checklist, old);
  assert.equal(resolveNewTicketType(f.db, inputs).snapshot.requireAfterPhoto, true);
  Object.assign(builtin, {version: 1, checklist: ["Сверить маркировку"]});
  assert.deepEqual(resolveNewTicketType(f.db, inputs).snapshot.checklist, ["Сверить маркировку"]);
});
test("Job-specific requirements gate start and completion; in-progress edits retain signed-off checklist evidence", t => {
  const f = prepare(t);
  const before = f.ticket().updated_at;
  assert.equal(f.update({items: [{id: null, label:"Проверить наличие напряжения"}, {id: null, label:"Осмотреть счётчик"}],
    requireBeforePhoto:true}), true);
  const first = f.ticket().checklist_items[0];
  assert.notEqual(f.ticket().updated_at, before);
  assert.throws(() => f.decide("start"), /фото до начала/);
  f.update({requireBeforePhoto:false});
  f.decide("start");
  assert.throws(() => f.update({requireBeforePhoto:true}), /После начала/);
  f.db.updateTicketChecklistItem(f.ticket().id, first.id, {completed:true, completedBy:f.worker.id});
  const evidence = structuredClone(f.ticket().checklist_items[0]);
  assert.throws(() => f.update({items: []}), /нельзя удалить/);
  assert.throws(() => f.update({items: [{id:first.id, label:"Осмотрен автомат"}]}), /нельзя переименовать/);
  f.update({items:[{id:first.id,label:first.label}, {id:null, label:"Подтвердить восстановление питания"}], requireAfterPhoto:true});
  assert.deepEqual(f.ticket().checklist_items[0], evidence);
  assert.throws(() => f.decide("submit"), /чек-лист/);
  f.db.updateTicketChecklistItem(f.ticket().id, f.ticket().checklist_items[1].id, {completed:true, completedBy:f.worker.id});
  assert.throws(() => f.decide("submit"), /фото/i);
  f.update({requireAfterPhoto:false});
  assert.equal(f.update({}), false);
  f.decide("submit");
  const audit = f.db.data.audit_log.filter(e => e.action === "ticket_work_requirements_changed");
  assert.equal(audit.length, 4);
  assert.equal(audit.at(-1).changes.before.requireAfterPhoto, true);
  assert.equal(audit.at(-1).changes.after.requireAfterPhoto, false);
  assert.equal(f.db.data.ticket_history.filter(e=>e.type === "work_requirements_changed").length, 4);
});
test("Wrong scope, stale edits, unknown or duplicate items, approved work, submitted estimates and maintenance plans cannot overwrite requirements", t => {
  const f = prepare(t);
  assert.throws(() => f.update({}, f.worker), e => e.status === 403);
  const foreignManager = f.db.createUser({fullName:"Диспетчер другого объекта", email:"foreign-work-plan@example.org",
    password:"test-password-123", role:"manager", propertyId:f.other.id});
  assert.throws(() => f.update({}, foreignManager), e => e.status === 403);
  f.update({items:[{id:null, label:"Определить причину"}]});
  const {id, label} = f.ticket().checklist_items[0];
  assert.throws(() => f.update({workflowUpdatedAt:"2026-01-01T00:00:00.000Z"}), e => e.code === "VERSION_CONFLICT");
  assert.throws(() => f.update({items:[{id, label},{id,label}]}), /повторяется/);
  assert.throws(() => f.update({items:[{id:"foreign-id", label}]}), /отсутствует/);
  assert.deepEqual(f.ticket().checklist_items.map(i=>i.id), [id]);
  for (const [object, key, value] of [[f.workflow(), "approvedVersion", 1], [f.ticket(), "maintenance_plan_id","plan-1"]]) {
    object[key] = value;
    assert.equal(canPlanTicketWork(f.db, f.manager, f.ticket(), f.workflow()), false);
    assert.throws(() => f.update({items:[]}), e => e.status === 409);
    object[key] = null;
  }
  f.db.data.estimates.push({ticketId:f.ticket().id,status:"submitted"});
  assert.throws(() => f.update({items:[]}), e=>e.status===409);
});
