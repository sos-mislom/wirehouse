import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from '../fixtures.mjs';
import {postgresFixture} from './helpers.mjs';
import {startBusinessHttp} from './http-fixture.mjs';
import {migrate} from '../../apps/api/src/persistence/migrate.js';
import {openDatabase} from '../../apps/api/src/persistence/database.js';
import {saveOperation,runMaintenance} from '../../apps/api/src/operations.js';

const planInput=f=>({propertyId:f.property.id,unitId:f.unit.id,name:'Плановый осмотр',responsibleId:f.worker.id,planYear:2030,nextDate:'2030-01-01',endDate:'2030-01-03',recurrence:'days',intervalCount:1,checklist:['Осмотреть'],active:true});

test('Migration037 preserves populated pre037 schedules, task prices, approvals, logs and all financial records with only nullable new columns',{timeout:180000},async t=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=fixture();t.after(f.cleanup);
 const pricing=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Ранее согласованная услуга',paid:true,basePrice:25,hourlyRate:100});
 const plan=saveOperation(f.db,f.manager,'plans',null,planInput(f));
 const ticket=f.db.createTicket({unitId:f.unit.id,createdBy:f.manager.id,assignedTo:f.worker.id,maintenancePlanId:plan.id,serviceId:pricing.id,category:'maintenance',priority:'medium',title:'Прежняя заявка ППР',description:'Существующая работа'});
 f.db.getById('tickets',ticket.id).work_logs.push({id:'historic-log',description:'Прежний осмотр',hours:2,hourlyRate:75,materialCost:10,cost:160,createdBy:f.worker.id,createdByName:f.worker.full_name,createdAt:'2026-10-01T10:00:00Z'});
 const pg=await postgresFixture(f.db.data);t.after(pg.cleanup);const baseline=await pg.readState();
 // Downgrade only the disposable owned database to the exact pre037 column set.
 await pg.pool.query("DROP TRIGGER maintenance_ticket_service_immutable ON warehouse.tickets; DROP FUNCTION warehouse.protect_maintenance_service(); ALTER TABLE warehouse.tickets DROP COLUMN maintenance_service_id; ALTER TABLE warehouse.maintenance_plans DROP COLUMN service_id; DELETE FROM warehouse.schema_migrations WHERE name='037-maintenance-service.sql'");
 const oldPlan=(await pg.pool.query('SELECT to_jsonb(p) AS value FROM warehouse.maintenance_plans p WHERE id=$1',[plan.id])).rows[0].value;
 const oldTicket=(await pg.pool.query('SELECT to_jsonb(t) AS value FROM warehouse.tickets t WHERE id=$1',[ticket.id])).rows[0].value;
 assert.equal((await migrate(pg.pool)).status,'migrated');
 assert.deepEqual((await pg.pool.query("SELECT to_jsonb(p)-'service_id' AS value FROM warehouse.maintenance_plans p WHERE id=$1",[plan.id])).rows[0].value,oldPlan);
 assert.deepEqual((await pg.pool.query("SELECT to_jsonb(t)-'maintenance_service_id' AS value FROM warehouse.tickets t WHERE id=$1",[ticket.id])).rows[0].value,oldTicket);
 assert.deepEqual(await pg.readState(),baseline);
 assert.equal((await migrate(pg.pool)).status,'already-migrated');
});

test('HTTP/SQL plan service scope and immutable issued classification preserve payment terms and work rates across later edits',{timeout:180000},async t=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=fixture();t.after(f.cleanup);
 const a=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Вентиляция',code:'VENT',paid:true,basePrice:500,hourlyRate:900});
 const b=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Обслуживание здания',code:'BUILD',hourlyRate:700});
 const foreign=saveOperation(f.db,f.admin,'services',null,{propertyId:f.other.id,name:'Чужой объект'});
 const {call,pg}=await startBusinessHttp(t,f);const db=await openDatabase({databaseUrl:pg.url});t.after(()=>db.close());
 const before=await pg.readState();const denied=await call('/api/operations/plans',f.manager,'POST',{...planInput(f),serviceId:foreign.id});assert.equal(denied.status,400);assert.equal(denied.body.code,'SERVICE_CONTEXT_MISMATCH');assert.deepEqual(await pg.readState(),before);
 assert.equal((await call('/api/operations/plans',f.worker,'POST',{...planInput(f),serviceId:a.id})).status,403);
 const created=await call('/api/operations/plans',f.manager,'POST',{...planInput(f),serviceId:a.id});assert.equal(created.status,201,JSON.stringify(created.body));const plan=created.body.item;
 const legacyEdit=await call(`/api/operations/plans/${plan.id}`,f.manager,'PUT',{propertyId:f.property.id,name:'Уточнённый осмотр',updatedAt:plan.updatedAt});assert.equal(legacyEdit.status,200);assert.equal(legacyEdit.body.item.serviceId,a.id);
 let firstId;await db.requestScope({},()=>{[firstId]=runMaintenance(db,'2030-01-01');});
 let state=await pg.readState();const first=state.tickets.find(row=>row.id===firstId),workflow=state.ticket_workflows.find(row=>row.ticketId===firstId);assert.equal(first.maintenance_service_id,a.id);assert.equal(first.service_id,null);assert.equal(workflow.paid,false);assert.equal(workflow.amount,0);assert.notEqual(workflow.state,'awaiting_approval');
 const read=await call(`/api/tickets/${firstId}`,f.worker);assert.equal(read.status,200);assert.equal(read.body.item.maintenanceServiceId,a.id);assert.equal(read.body.item.financialAccess,false);
 const logged=await call(`/api/operations/tickets/${firstId}/work`,f.worker,'POST',{description:'Осмотр',hours:2,materialCost:10});assert.equal(logged.status,201,JSON.stringify(logged.body));assert.equal(logged.body.item.serviceId,a.id);assert.equal('cost' in logged.body.item,false);
 state=await pg.readState();const log=state.tickets.find(row=>row.id===firstId).work_logs.at(-1);assert.equal(log.hourlyRate,0);assert.equal(log.rateServiceId,null);assert.equal(log.cost,10);
 const frozen=state.tickets.find(row=>row.id===firstId),frozenWorkflow=state.ticket_workflows.find(row=>row.ticketId===firstId);
 const changed=await call(`/api/operations/plans/${plan.id}`,f.manager,'PUT',{propertyId:f.property.id,name:'Уточнённый осмотр',updatedAt:legacyEdit.body.item.updatedAt,serviceId:b.id});assert.equal(changed.status,200,JSON.stringify(changed.body));
 let secondId;await db.requestScope({},()=>{[secondId]=runMaintenance(db,'2030-01-02');});state=await pg.readState();assert.equal(state.tickets.find(row=>row.id===secondId).maintenance_service_id,b.id);assert.deepEqual(state.tickets.find(row=>row.id===firstId),frozen);assert.deepEqual(state.ticket_workflows.find(row=>row.ticketId===firstId),frozenWorkflow);
 await assert.rejects(pg.pool.query('UPDATE warehouse.maintenance_plans SET service_id=$1 WHERE id=$2',[foreign.id,plan.id]),error=>error.code==='23503');
 await assert.rejects(pg.pool.query('UPDATE warehouse.tickets SET maintenance_service_id=$1 WHERE id=$2',[b.id,firstId]),error=>error.code==='23514');
 await assert.rejects(pg.pool.query("INSERT INTO warehouse.tickets(id,number,unit_id,property_id,status,title,maintenance_plan_id,maintenance_service_id) VALUES('foreign-classification','SD-SQL-FOREIGN',$1,$2,'new','Invalid',$3,$4)",[f.unit.id,f.property.id,plan.id,foreign.id]),error=>error.code==='23503');
 await assert.rejects(pg.pool.query('UPDATE warehouse.tickets SET property_id=$1 WHERE id=$2',[f.other.id,firstId]),error=>['23503','23514'].includes(error.code));
 assert.deepEqual(await pg.readState(),state,'Direct SQL failures roll back without rewriting tasks or plans');
});
