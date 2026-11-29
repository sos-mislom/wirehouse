import test from "node:test";
import assert from "node:assert/strict";
import { searchTickets } from "../apps/api/src/domain/ticket-search.js";
import {filterTickets} from '../packages/contracts/src/ticket-search.ts';
test("Archive combines room, applicant, category, period and text without searching outside its supplied scope", () => {
  const row = {
    id: "a",
    number: "SD-1",
    title: "Замена вентилятора",
    description: "Шум",
    unitId: "unit-1",
    unitNumber: "101",
    createdBy: "ivan",
    createdByName: "Иван",
    createdAt: "2026-10-10T08:00:00Z",
    status: "closed",
    category: "ventilation",
  };
  const rows = [
    row,
    { ...row, id: "b", unitId: "unit-2" },
    { ...row, id: "c", createdBy: "petr" },
    { ...row, id: "d", createdAt: "2026-09-30T08:00:00Z" },
    { ...row, id: "e", status: "new" },
  ];
  const query = new URLSearchParams({
    archive: "true",
    unitId: "unit-1",
    createdBy: "ivan",
    category: "ventilation",
    from: "2026-10-01",
    to: "2026-10-31",
    q: "ВЕНТИЛЯТОР",
  });
  assert.deepEqual(
    searchTickets(rows, query).map((r) => r.id),
    ["a"],
  );
  assert.deepEqual(searchTickets([], query), []);
  assert.throws(
    () =>
      searchTickets(
        rows,
        new URLSearchParams({ from: "2026-11-01", to: "2026-10-31" }),
      ),
    /период/,
  );
});
test('All specified register dimensions intersect and overdue ignores finished tasks',()=>{
 const at=Date.parse('2026-11-29T10:00:00Z'),row={id:'own',number:'SD1',title:'Осмотр',description:'Проверка',unitId:'u',createdBy:'requester',createdAt:'2026-11-28T12:00:00Z',status:'in_progress',category:'other',propertyId:'p',tenantId:'party',serviceId:'service',assignedTo:'worker',priority:'high',sourceChannel:'email',slaDueAt:'2026-11-29T09:00:00Z'};
 const filter=(rows,params)=>filterTickets(rows,params,at);
 const query=new URLSearchParams({propertyId:'p',tenantId:'party',serviceId:'service',priority:'high',assignedTo:'worker',sourceChannel:'email',overdue:'true',unitId:'u',createdBy:'requester',category:'other',from:'2026-11-28',to:'2026-11-29'});
 assert.deepEqual(filter([row],query).map(t=>t.id),['own']);
 for(const key of ['propertyId','tenantId','serviceId','priority','assignedTo','sourceChannel','unitId','createdBy','category']){const wrong=new URLSearchParams(query);wrong.set(key,'different');assert.deepEqual(filter([row],wrong),[],key);}
 assert.deepEqual(filter([{...row,status:'closed'}],query),[]);
 const unassigned=new URLSearchParams({assignedTo:'unassigned'});assert.equal(filter([{...row,assignedTo:null},row],unassigned).length,1);
});
