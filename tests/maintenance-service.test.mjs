import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';
import {saveOperation,runMaintenance,addWorkLog,getOperations} from '../apps/api/src/operations.js';
import {operationSchemas,ticketCreate} from '../packages/contracts/src/requests.ts';
import {operationFormDto} from '../apps/web/src/api/operation-form.ts';
import {workflowFor} from '../apps/api/src/domain/ticket-workflow.js';
import {createNormalizersService} from '../apps/api/src/services/normalizers.js';

const planInput=f=>({propertyId:f.property.id,unitId:f.unit.id,name:'Осмотр вентиляции',responsibleId:f.worker.id,planYear:2030,nextDate:'2030-01-01',endDate:'2030-01-03',recurrence:'days',intervalCount:1,checklist:['Проверить фильтр'],active:true});

test('Maintenance form and strict request contract preserve nullable service metadata and old clients',t=>{
 const f=fixture();t.after(f.cleanup);
 const body=planInput(f);assert.equal(operationSchemas.plans.safeParse(body).success,true);
 assert.equal(operationSchemas.plans.safeParse({...body,serviceId:null}).success,true);
 assert.equal(operationSchemas.plans.safeParse({...body,serviceId:'../wrong'}).success,false);
 const selected=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Вентиляция',code:'VENT'});
 const dto=operationFormDto('plans',{...body,serviceId:selected.id});assert.equal(dto.serviceId,selected.id);
 const plan=saveOperation(f.db,f.manager,'plans',null,operationSchemas.plans.parse(dto));assert.equal(plan.serviceId,selected.id);
 const updated=saveOperation(f.db,f.manager,'plans',plan.id,{propertyId:f.property.id,name:'Проверка вентиляции',updatedAt:plan.updatedAt});assert.equal(updated.serviceId,selected.id,'Legacy updates without field retain the association');
 assert.deepEqual(operationFormDto('plans',{serviceId:''}),{serviceId:null});
 assert.equal(ticketCreate.safeParse({unitId:f.unit.id,category:'maintenance',priority:'medium',title:'Подмена',description:'Подмена',maintenanceServiceId:selected.id}).success,false,'The generated classification is not a public ticket-create control');
});

test('New PPR tasks pin the planned service without introducing paid approval or hourly rates and never rewrite old tasks',t=>{
 const f=fixture();t.after(f.cleanup);
 const a=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Вентиляция',code:'VENT',paid:true,basePrice:500,hourlyRate:900});
 const b=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Обслуживание здания',code:'BUILD',hourlyRate:700});
 let plan=saveOperation(f.db,f.manager,'plans',null,{...planInput(f),serviceId:a.id});
 const [firstId]=runMaintenance(f.db,'2030-01-01');const first=f.db.getById('tickets',firstId);assert.equal(first.maintenance_service_id,a.id);assert.equal(first.service_id,null);
 const workflow=workflowFor(f.db,firstId);assert.equal(workflow.paid,false);assert.equal(workflow.amount,0);assert.notEqual(workflow.state,'awaiting_approval');
 const logged=addWorkLog(f.db,f.worker,firstId,{description:'Осмотр',hours:2,materialCost:10});assert.equal(logged.serviceId,a.id);assert.equal(logged.rateServiceId,null);assert.equal(logged.hourlyRate,0);assert.equal(logged.cost,10);
 const normalize=createNormalizersService({db:f.db});assert.equal(normalize.normalizeTicket(f.db.getTicket(firstId)).maintenanceServiceId,a.id);
 const before=JSON.stringify(first),workflowBefore=JSON.stringify(workflow);
 plan=saveOperation(f.db,f.manager,'plans',plan.id,{propertyId:f.property.id,name:plan.name,updatedAt:plan.updatedAt,serviceId:b.id});
 const [secondId]=runMaintenance(f.db,'2030-01-02');assert.equal(f.db.getById('tickets',secondId).maintenance_service_id,b.id);assert.equal(JSON.stringify(first),before);assert.equal(JSON.stringify(workflow),workflowBefore);
 plan=saveOperation(f.db,f.manager,'plans',plan.id,{propertyId:f.property.id,name:plan.name,updatedAt:plan.updatedAt,serviceId:null});
 const [thirdId]=runMaintenance(f.db,'2030-01-03');assert.equal(f.db.getById('tickets',thirdId).maintenance_service_id,null);assert.equal(runMaintenance(f.db,'2030-01-03').length,0);
 assert.equal(getOperations(f.db,f.manager).plans.find(row=>row.id===plan.id).serviceId,null);
});

test('Maintenance service references reject another property and absent services atomically without broadening write permissions',t=>{
 const f=fixture();t.after(f.cleanup);const foreign=saveOperation(f.db,f.admin,'services',null,{propertyId:f.other.id,name:'Чужой объект'});
 const before=JSON.stringify(f.db.data);
 for(const serviceId of [foreign.id,'missing']){assert.throws(()=>saveOperation(f.db,f.manager,'plans',null,{...planInput(f),serviceId}),error=>error.code==='SERVICE_CONTEXT_MISMATCH');assert.equal(JSON.stringify(f.db.data),before);}
 assert.throws(()=>saveOperation(f.db,f.worker,'plans',null,{...planInput(f),serviceId:null}),error=>error.status===403);assert.equal(JSON.stringify(f.db.data),before);
});
