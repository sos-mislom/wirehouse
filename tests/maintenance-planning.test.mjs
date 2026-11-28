import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { fixture } from "./fixtures.mjs";
import {
  saveOperation,
  runMaintenance,
  addWorkLog,
} from "../apps/api/src/operations.js";
import { saveDispatch } from "../apps/api/src/domain/dispatch.js";
import {
  prepareMaintenanceImport,
  commitMaintenanceImport,
} from "../apps/api/src/services/maintenance-import.js";
import { maintenanceImportColumns } from "../packages/contracts/src/maintenance-import.ts";
import {
  maintenanceProgress,
  changeMaintenanceTask,
} from "../apps/api/src/domain/maintenance-progress.js";
import { maintenanceReportFile } from "../apps/api/src/services/maintenance-report.js";
import {
  decideTicket,
  workflowFor,
} from "../apps/api/src/domain/ticket-workflow.js";

function team(
  f,
  propertyId = f.property.id,
  name = "Инженерная служба",
  memberIds = [f.worker.id],
) {
  return saveDispatch(f.db, f.admin, "teams", null, {
    propertyId,
    name,
    memberIds,
    active: true,
    updatedAt: null,
  });
}
function file(f, service, overrides = {}) {
  const values = {
    key: "PPR-FULL",
    property: f.property.id,
    unit: f.unit.id,
    name: "Обслуживание фильтра",
    recurrence: "months",
    intervalCount: "1",
    nextDate: "2030-01-31",
    checklist: "Осмотр|Замена",
    planYear: "2030",
    quantity: "2,5",
    responsibleTeam: service.id,
    responsible: f.worker.id,
    normHours: "1,25",
    materials: "Фильтр — 1 шт.",
    qualification: "Техник",
    ...overrides,
  };
  const fields = Object.keys(maintenanceImportColumns);
  const csv = [
    fields.map((key) => maintenanceImportColumns[key]),
    fields.map((key) => values[key] ?? ""),
  ]
    .map((r) =>
      r.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(";"),
    )
    .join("\r\n");
  return {
    fileName: "full-ppr.csv",
    contentBase64: Buffer.from(csv).toString("base64"),
  };
}
function plan(f, service, overrides = {}) {
  return saveOperation(f.db, f.admin, "plans", null, {
    propertyId: f.property.id,
    unitId: f.unit.id,
    responsibleId: f.worker.id,
    responsibleTeamId: service.id,
    name: "План обслуживания",
    planYear: 2030,
    quantity: 2.5,
    normHours: 1.25,
    materials: "Фильтр",
    qualification: "Техник",
    recurrence: "months",
    intervalCount: 1,
    nextDate: "2030-01-31",
    endDate: "2030-03-31",
    checklist: ["Осмотреть"],
    active: true,
    ...overrides,
  });
}
function act(f, ticketId, actor, action) {
  return decideTicket(f.db, actor, ticketId, {
    updatedAt: workflowFor(f.db, ticketId).updatedAt,
    action,
    reason: "",
  });
}
test("Full PPR import persists year, work volume, service and norms; quantity never multiplies calendar tasks", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const service = team(f);
  const input = file(f, service);
  const { preview, prepared } = await prepareMaintenanceImport(
    f.db,
    f.manager,
    input,
  );
  assert.equal(preview.summary.errors, 0);
  assert.equal(preview.rows[0].responsibleTeam, service.name);
  assert.equal(prepared[0].payload.endDate, "2030-12-31");
  const result = await commitMaintenanceImport(f.db, f.manager, {
    ...input,
    previewHash: preview.previewHash,
  });
  const saved = f.db.getById("maintenance_plans", result.ids[0]);
  assert.deepEqual(
    [
      saved.planYear,
      saved.quantity,
      saved.responsibleTeamId,
      saved.normHours,
      saved.materials,
      saved.qualification,
    ],
    [2030, 2.5, service.id, 1.25, "Фильтр — 1 шт.", "Техник"],
  );
  const ids = runMaintenance(f.db, "2031-01-31");
  assert.equal(ids.length, 12);
  assert.equal(runMaintenance(f.db, "2031-01-31").length, 0);
  assert.ok(
    f.db.data.tickets.every(
      (task) =>
        task.maintenance_date.startsWith("2030-") &&
        task.assigned_to === f.worker.id,
    ),
  );
  assert.ok(ids.every((id) => workflowFor(f.db, id).teamId === service.id));
  assert.match(f.db.getTicket(ids[0]).description, /Объем работы: 2,5/);
  assert.match(f.db.getTicket(ids[0]).description, /Материалы: Фильтр/);
  const oldTasks = structuredClone(f.db.data.tickets);
  const replacement = team(f, f.property.id, "Резервная служба");
  saveOperation(f.db, f.manager, "plans", saved.id, {
    responsibleTeamId: replacement.id,
    quantity: 10,
    normHours: 2,
  });
  assert.deepEqual(f.db.data.tickets, oldTasks);
  assert.ok(ids.every((id) => workflowFor(f.db, id).teamId === service.id));
  const repeated = await prepareMaintenanceImport(f.db, f.manager, input);
  assert.equal(
    (
      await commitMaintenanceImport(f.db, f.manager, {
        ...input,
        previewHash: repeated.preview.previewHash,
      })
    ).created,
    0,
  );
  assert.equal(f.db.getById("maintenance_plans", saved.id).quantity, 10);
});

test("PPR import rejects invalid volume/year/service and does not guess ambiguous service names", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const service = team(f),
    foreign = team(f, f.other.id, "Другая служба", []);
  for (const overrides of [
    { quantity: "0" },
    { quantity: "-2" },
    { quantity: "NaN" },
    { planYear: "2029" },
    { endDate: "2031-01-31" },
    { responsibleTeam: foreign.id },
  ]) {
    const result = await prepareMaintenanceImport(
      f.db,
      f.manager,
      file(f, service, overrides),
    );
    assert.equal(result.preview.summary.errors, 1, JSON.stringify(overrides));
    assert.equal(f.db.data.maintenance_plans.length, 0);
  }
  team(f, f.property.id, service.name);
  const ambiguous = await prepareMaintenanceImport(
    f.db,
    f.manager,
    file(f, service, { responsibleTeam: service.name }),
  );
  assert.match(
    ambiguous.preview.rows[0].messages.join(),
    /Ответственная служба: несколько совпадений/,
  );
  const empty = team(f, f.property.id, "Без участников", []);
  const mismatch = await prepareMaintenanceImport(
    f.db,
    f.manager,
    file(f, empty),
  );
  assert.match(mismatch.preview.rows[0].messages.join(), /не входит/);
});

test("Explicit annual schedules stay within their selected year without cutting existing open-ended plans", (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const base = {
    propertyId: f.property.id,
    unitId: f.unit.id,
    name: "Годовой график",
    recurrence: "months",
    intervalCount: 1,
    nextDate: "2030-01-31",
    checklist: ["Осмотреть"],
  };
  for (const values of [
    { planYear: 2029 },
    { planYear: 2030, endDate: "2031-01-31" },
  ])
    assert.throws(
      () => saveOperation(f.db, f.admin, "plans", null, { ...base, ...values }),
      /году плана/,
    );
  assert.equal(f.db.data.maintenance_plans.length, 0);
  const annual = saveOperation(f.db, f.admin, "plans", null, {
    ...base,
    planYear: 2030,
  });
  assert.equal(annual.endDate, "2030-12-31");
  const legacy = saveOperation(f.db, f.admin, "plans", null, base);
  assert.equal(legacy.endDate, null);
  runMaintenance(f.db, "2031-02-28");
  const oldTasks = structuredClone(f.db.data.tickets);
  const oldCursor = legacy.nextDate;
  const edit = saveOperation(f.db, f.admin, "plans", legacy.id, {
    quantity: 2,
  });
  assert.equal(edit.planYear, 2030);
  assert.equal(edit.nextDate, oldCursor);
  assert.equal(edit.endDate, null);
  assert.equal(edit.active, true);
  const finished = saveOperation(f.db, f.admin, "plans", annual.id, {
    quantity: 3,
  });
  assert.equal(finished.active, false);
  assert.equal(finished.planYear, 2030);
  assert.equal(finished.endDate, "2030-12-31");
  assert.deepEqual(f.db.data.tickets, oldTasks);
  assert.throws(
    () => saveOperation(f.db, f.admin, "plans", legacy.id, { planYear: 2032 }),
    /году плана/,
  );
});

test("PPR report applies the same scoped property/service/planned-date filters to totals, groups and real XLSX", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const service = team(f),
    p = plan(f, service);
  const ids = runMaintenance(f.db, "2030-03-31");
  assert.equal(ids.length, 3);
  act(f, ids[0], f.worker, "start");
  addWorkLog(f.db, f.worker, ids[0], {
    description: "Замена фильтра",
    hours: 1.25,
  });
  for (const item of f.db.getTicket(ids[0]).checklist_items)
    f.db.updateTicketChecklistItem(ids[0], item.id, {
      completed: true,
      completedBy: f.worker.id,
    });
  act(f, ids[0], f.worker, "submit");
  act(f, ids[0], f.manager, "accept");
  act(f, ids[0], f.worker, "close");
  const second = f.db.getById("tickets", ids[1]);
  changeMaintenanceTask(f.db, f.manager, ids[1], {
    updatedAt: second.updated_at,
    toDate: "2099-01-01T12:00:00Z",
    reason: "Нет доступа",
    remark: "Нужен ключ",
  });
  f.db.getById("tickets", ids[2]).sla_due_at = "2000-01-01T12:00:00Z";
  const otherPlan = saveOperation(f.db, f.admin, "plans", null, {
    name: "Чужой объект",
    propertyId: f.other.id,
    unitId: f.otherUnit.id,
    recurrence: "months",
    intervalCount: 1,
    nextDate: "2030-02-01",
    endDate: "2030-02-01",
    checklist: ["Проверить"],
  });
  runMaintenance(f.db, "2030-03-31");
  const report = maintenanceProgress(f.db, f.manager, {
    propertyId: f.property.id,
    teamId: service.id,
    from: "2030-01-01",
    to: "2030-03-31",
  });
  assert.deepEqual(report.summary, {
    planned: 3,
    completed: 1,
    overdue: 1,
    rescheduled: 1,
    completionPercent: 33.3,
    actualHours: 1.25,
  });
  assert.equal(report.byProperty.length, 1);
  assert.equal(report.byTeam.length, 1);
  assert.equal(report.byTeam[0].completionPercent, 33.3);
  assert.ok(
    report.items.every(
      (i) =>
        i.planId === p.id &&
        i.planId !== otherPlan.id &&
        i.teamName === service.name,
    ),
  );
  const filters = {
    propertyId: f.property.id,
    teamId: service.id,
    from: "2030-02-01",
    to: "2030-02-28",
  };
  assert.equal(
    maintenanceProgress(f.db, f.manager, filters).summary.planned,
    1,
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    await maintenanceReportFile(f.db, f.manager, filters),
  );
  const tasks = workbook.getWorksheet("Задания");
  assert.equal(tasks.rowCount, 2);
  assert.equal(tasks.getCell("A2").value, second.number);
  assert.equal(tasks.getCell("D2").value, service.name);
  assert.equal(workbook.getWorksheet("План-факт").getCell("C3").value, 1);
  assert.throws(
    () => maintenanceProgress(f.db, f.manager, { propertyId: f.other.id }),
    (e) => e.status === 403,
  );
  assert.throws(
    () => maintenanceProgress(f.db, { ...f.worker, role: "tenant" }),
    (e) => e.status === 403,
  );
  assert.throws(
    () =>
      maintenanceProgress(f.db, f.manager, {
        from: "2030-03-01",
        to: "2030-02-01",
      }),
    /раньше/,
  );
  assert.throws(
    () => maintenanceProgress(f.db, f.manager, { from: "2030-02-31" }),
    /дата|даты|периода/i,
  );
  const empty = maintenanceProgress(f.db, f.manager, { from: "2040-01-01" });
  assert.equal(empty.summary.completionPercent, 0);
});
