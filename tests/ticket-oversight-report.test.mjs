import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { fixture } from "./fixtures.mjs";
import {
  saveTicketType,
  ensureTicketTypes,
} from "../apps/api/src/domain/ticket-catalog.js";
import { initializeTicketSla } from "../apps/api/src/domain/ticket-sla.js";
import { ticketOversightReport,ticketStatistics } from "../apps/api/src/domain/ticket-oversight.js";
import { ticketOversightFile } from "../apps/api/src/services/ticket-oversight-report.js";
test('Numeric workload groups keep new/in-progress/completed/active-overdue separate for each source and worker',()=>{
 const base={propertyId:'p',propertyName:'Склад',ticketTypeId:'type',ticketTypeTitle:'Осмотр',category:'other',teamId:'team',teamName:'Инженеры',assignedTo:'worker',assignedToName:'Андрей',sourceChannel:'phone',sla:{reaction:{overdue:false},completion:{overdue:true}}};
 const groups=ticketStatistics([{...base,status:'new'},{...base,status:'in_progress'},{...base,status:'closed'},{...base,status:'rejected'},{...base,status:'new',sourceChannel:'email',assignedTo:null,assignedToName:null}]);
 assert.deepEqual(groups.source.find(g=>g.id==='phone'),{id:'phone',label:'Телефон',total:4,new:1,inProgress:1,completed:1,overdue:2});
 assert.equal(groups.assignee.find(g=>g.id==='none').new,1);assert.equal(groups.type[0].total,5);assert.equal(groups.status.find(g=>g.id==='closed').overdue,0);
});

test("Reports scope every row and repeat group, preserve typed values in real XLSX, and exclude planned maintenance by default", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  ensureTicketTypes(f.db, f.property.id);
  const original = f.db.data.ticket_types.find(
      (row) => row.baseCategory === "other",
    ),
    { id, version, createdAt, ...body } = original;
  saveTicketType(f.db, f.manager, id, {
    ...body,
    fields: [
      {
        key: "reading",
        title: "Замер",
        type: "number",
        required: true,
        min: null,
        max: null,
      },
      { key: "safe", title: "Безопасно", type: "boolean", required: true },
    ],
  });
  const make = (unit = f.unit, extra = {}) => {
    const row = f.db.createTicket({
        unitId: unit.id,
        category: "other",
        priority: "medium",
        title: "Осмотр",
        description: "Осмотр",
        createdBy: f.manager.id,
        customFields: unit.id === f.unit.id ? { reading: 0, safe: false } : {},
        ...extra,
      }),
      stored = f.db.data.tickets.find((item) => item.id === row.id);
    initializeTicketSla(
      f.db,
      stored,
      f.db.data.ticket_workflows.find((item) => item.ticketId === row.id),
    );
    return stored;
  };
  const first = make(),
    second = make();
  make(f.otherUnit);
  const scheduled = make();
  scheduled.maintenance_plan_id = "private-synthetic-plan-only";
  const report = ticketOversightReport(f.db, f.manager, new URLSearchParams());
  assert.equal(report.items.length, 2);
  assert.equal(report.repeats.length, 1);
  assert.deepEqual(
    new Set(report.repeats[0].ticketIds),
    new Set([first.id, second.id]),
  );
  assert.equal(
    report.items.some((row) => row.unitId === f.otherUnit.id),
    false,
  );
  assert.equal(report.items[0].customFields.reading, 0);
  assert.equal(report.items[0].customFields.safe, false);
  assert.equal(
    ticketOversightReport(
      f.db,
      f.manager,
      new URLSearchParams({ includeMaintenance: "true" }),
    ).items.length,
    3,
  );
  assert.throws(
    () => ticketOversightReport(f.db, f.worker, new URLSearchParams()),
    (error) => error.status === 403,
  );
  assert.throws(
    () =>
      ticketOversightReport(
        f.db,
        f.manager,
        new URLSearchParams({ from: "2026-02-31" }),
      ),
    (error) => error.code === "INVALID_REPORT_PERIOD",
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await ticketOversightFile(report));
  const sheet = workbook.getWorksheet("Сроки заявок");
  assert.equal(sheet.rowCount, 3);
  assert.ok(sheet.getRow(1).values.includes('Источник'));assert.ok(sheet.getRow(1).values.includes('Статус'));assert.ok(workbook.getWorksheet('Сводка').rowCount>1);
  const headers = sheet.getRow(1).values;
  assert.equal(sheet.getCell(2, headers.indexOf("Замер · Число")).value, 0);
  assert.equal(
    sheet.getCell(2, headers.indexOf("Безопасно · Да / нет")).value,
    false,
  );
  assert.equal(
    workbook.getWorksheet("Повторные обращения").getCell("D2").value,
    2,
  );
});

test("Category grouping exports all member rooms instead of presenting the first room as the whole group",async t=>{
 const f=fixture();t.after(f.cleanup);
 const another=f.db.createUnit({propertyId:f.property.id,number:"102",floor:1,area:80,type:"office",status:"vacant"});
 for(const unit of [f.unit,another])f.db.createTicket({unitId:unit.id,category:"other",priority:"medium",title:"Осмотр",description:"Осмотр",createdBy:f.manager.id});
 const report=ticketOversightReport(f.db,f.manager,new URLSearchParams({repeatBy:"category"}));assert.equal(report.repeats.length,1);assert.equal(report.repeats[0].count,2);
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(await ticketOversightFile(report));const rooms=workbook.getWorksheet("Повторные обращения").getCell("A2").value;assert.match(rooms,/101/);assert.match(rooms,/102/);
});
