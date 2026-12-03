import test from 'node:test';
import assert from 'node:assert/strict';
import {operationFormDto,workLogFormDto} from '../apps/web/src/api/operation-form.ts';
import {serviceParentCandidates,serviceUnitLabel} from '../apps/web/src/features/operations/service-catalog.ts';
import {operationSchemas,workLogCreate} from '../packages/contracts/src/requests.ts';
import {fixture} from './fixtures.mjs';
import {saveOperation,addWorkLog} from '../apps/api/src/operations.js';

test('Service forms send explicit catalog analytics, preserve legacy nullable fields and exclude server-owned state',()=>{
 const draft={id:'row',propertyId:'property',name:'Обход',updatedAt:'2026-12-03T08:00:00Z',code:'OPS-1',parentId:'group',unit:'hour',basePrice:0,hourlyRate:100,active:true,createdAt:'server',integrationStatus:'linked',cost:900,serviceId:'stray'};
 const dto=operationFormDto('services',draft);
 assert.deepEqual(operationSchemas.services.parse(dto),{propertyId:'property',name:'Обход',updatedAt:'2026-12-03T08:00:00Z',code:'OPS-1',parentId:'group',unit:'hour',basePrice:0,hourlyRate:100,active:true});
 assert.deepEqual(operationFormDto('services',{code:'',parentId:'',unit:''}),{code:null,parentId:null,unit:null});
 assert.equal(Object.hasOwn(operationFormDto('services',{name:'Старая услуга'}),'unit'),false,'Unspecified old fields are not inferred');
});

test('Expense forms retain selected month independently of payment date and allow clearing optional analytics',()=>{
 const dto=operationFormDto('expenses',{propertyId:'property',name:'Обслуживание',amount:'1250.50',date:'2026-12-03',category:'Подрядчик',serviceId:'service',costArticle:'Вентиляция',period:'2026-11',serviceCode:'forged',hourlyRate:900});
 assert.equal(operationSchemas.expenses.safeParse(dto).success,true);assert.equal(dto.amount,1250.5);assert.equal(dto.period,'2026-11');assert.equal(dto.date,'2026-12-03');
 assert.equal(Object.hasOwn(dto,'hourlyRate'),false);assert.equal(Object.hasOwn(dto,'serviceCode'),false);
 assert.deepEqual(operationFormDto('expenses',{serviceId:'',costArticle:'',period:''}),{serviceId:null,costArticle:null,period:null});
});

test('Parent service choices exclude other properties, self and all descendants while preserving unrelated choices',()=>{
 const rows=[{id:'root',propertyId:'p'},{id:'edit',propertyId:'p',parentId:'root'},{id:'child',propertyId:'p',parentId:'edit'},{id:'leaf',propertyId:'p',parentId:'child'},{id:'other',propertyId:'q'},{id:'sibling',propertyId:'p',parentId:'root'}];
 assert.deepEqual(serviceParentCandidates(rows,'p','edit').map(row=>row.id),['root','sibling']);
 assert.equal(serviceUnitLabel('piece'),'Штука');assert.equal(serviceUnitLabel('шт'),'Штука');assert.equal(serviceUnitLabel(null),'Не указана');
});

test('Client work allocation preserves the ticket pricing service and omits rate controls in all three selections',t=>{
 const f=fixture();t.after(f.cleanup);
 const pricing=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Осмотр',code:'INSPECT',hourlyRate:100});
 const analytic=saveOperation(f.db,f.manager,'services',null,{propertyId:f.property.id,name:'Обслуживание',code:'OPS',hourlyRate:900});
 const ticket=f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,serviceId:pricing.id,assignedTo:f.worker.id,createdBy:f.manager.id,category:'electrical',priority:'medium',title:'Осмотр',description:'Осмотр освещения'});
 for(const [selection,expected] of [['',pricing.id],['__none__',null],[analytic.id,analytic.id]]){
  const dto=workLogFormDto({description:'Проверка',hours:'1.5',materialCost:'25',serviceId:selection,hourlyRate:999,rateServiceId:'forged'});
  assert.equal(workLogCreate.safeParse(dto).success,true);assert.equal(Object.hasOwn(dto,'hourlyRate'),false);assert.equal(Object.hasOwn(dto,'rateServiceId'),false);
  if(selection==='')assert.equal(Object.hasOwn(dto,'serviceId'),false);
  const log=addWorkLog(f.db,f.worker,ticket.id,dto);assert.equal(log.serviceId,expected);assert.equal(log.rateServiceId,pricing.id);assert.equal(log.hourlyRate,100);assert.equal(log.cost,175);
 }
});
