import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {fieldCommand,queueableFieldCommand} from '../packages/contracts/src/offline-commands.ts';
import {authorizeIdempotentReplay} from '../apps/api/src/http/idempotency.js';
import {preloadBody} from '../apps/api/src/http/body.js';
import {fixture} from './fixtures.mjs';
import {saveOperation} from '../apps/api/src/operations.js';
import {workflowFor,saveTerms} from '../apps/api/src/domain/ticket-workflow.js';
import {saveReadingPeriod,submitReading} from '../apps/api/src/domain/readings.js';
import {registerDocument} from '../apps/api/src/domain/documents.js';
import {correctReadingWithPhoto} from '../apps/api/src/services/reading-photo-correction.js';
import {offlineFieldFixture} from './offline-field-fixture.mjs';

const stamp='2026-11-29T10:00:00.000Z';
async function replay(f,actor,method,path,body,receipt){const bytes=Buffer.from(JSON.stringify(body)),req=Readable.from([bytes]);req.method=method;req.url=path;req.headers={'content-length':String(bytes.length)};await preloadBody(req);return()=>authorizeIdempotentReplay(f.db,actor,req,new URL(path,'https://fixture.invalid'),JSON.stringify(receipt));}
const ticket=f=>f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,createdBy:f.manager.id,assignedTo:f.worker.id,category:'other',priority:'medium',title:'Осмотр ворот',description:'Проверка'});

test('Explicit field-work policy includes versioned edits and excludes unsafe/dependent authentication or administrative commands',()=>{
 for(const [method,path]of[['PUT','/api/tickets/ticket-1'],['POST','/api/tickets/ticket-1/workflow/terms'],['POST','/api/readings/submissions/reading-1/review'],['PUT','/api/readings/submissions/reading-1/photo'],['POST','/api/readings/periods'],['POST','/api/operations/equipment'],['PUT','/api/operations/meters/meter-1'],['POST','/api/operations/plans'],['PUT','/api/operations/expenses/expense-1'],['POST','/api/documents/document-1/versions']]){
  assert.ok(fieldCommand(method,path),method+' '+path);assert.equal(queueableFieldCommand(method,path,{updatedAt:stamp}),true);
  if(['ticket-update','ticket-terms','reading-review','reading-photo','operation-update','document-version'].includes(fieldCommand(method,path).kind)){assert.equal(queueableFieldCommand(method,path,{}),false);assert.equal(queueableFieldCommand(method,path,{updatedAt:'unknown-version'}),false);}
 }
 for(const[method,path]of[['POST','/api/auth/staff/login'],['POST','/api/auth/tenant/request-otp'],['POST','/api/reports/access/export'],['PUT','/api/users/admin-1'],['POST','/api/accounting/sources/source-1/token'],['DELETE','/api/documents/document-1'],['POST','/api/integrations/accounting/source-1/messages'],['PUT','/api/operations/equipment'],['POST','/api/operations/meters/meter-1'],['POST','/api/operations/news']])assert.equal(fieldCommand(method,path),null,path);
});

test('Cached ticket edit and work terms recheck assignment, field privilege and financial permission instead of replaying old role authority',async(t)=>{
 const f=fixture();t.after(f.cleanup);const row=ticket(f),path='/api/tickets/'+row.id;
 assert.doesNotThrow(await replay(f,f.worker,'PUT',path,{status:'in_progress',updatedAt:stamp},{item:{id:row.id}}));
 const reassigned={...f.worker,id:'unassigned-worker'};assert.throws(await replay(f,reassigned,'PUT',path,{status:'in_progress',updatedAt:stamp},{item:{id:row.id}}),e=>e.status===403);
 assert.throws(await replay(f,f.worker,'PUT',path,{status:'in_progress',assignedTo:f.worker.id,updatedAt:stamp},{item:{id:row.id}}),e=>e.status===403);
 const tenant=f.db.getTenantPortalUser(f.tenant.id);assert.doesNotThrow(await replay(f,tenant,'PUT',path,{status:'rejected',updatedAt:stamp},{item:{id:row.id}}));assert.throws(await replay(f,tenant,'PUT',path,{status:'accepted',updatedAt:stamp},{item:{id:row.id}}),e=>e.status===403);
 const w=workflowFor(f.db,row.id);saveTerms(f.db,f.manager,row.id,{updatedAt:w.updatedAt,paid:false,amount:0,accountId:null,requireBeforePhoto:false,requireAfterPhoto:false});
 const termsOnly={...f.manager,permissions:['workspace.read','services.write','finance.read']};assert.doesNotThrow(await replay(f,termsOnly,'POST',path+'/workflow/terms',{updatedAt:stamp},{item:{...w}}));
 assert.throws(await replay(f,{...f.manager,permissions:['workspace.read','services.write']},'POST',path+'/workflow/terms',{updatedAt:stamp},{item:{...w}}),e=>e.status===403);
});

test('Operation receipts retain exact current and returned property scopes and privileged staff role',async(t)=>{
 const f=fixture();t.after(f.cleanup);const item=saveOperation(f.db,f.manager,'equipment',null,{propertyId:f.property.id,unitId:f.unit.id,name:'Ворота',type:'gate',status:'active'});
 const path='/api/operations/equipment/'+item.id;assert.doesNotThrow(await replay(f,f.manager,'PUT',path,{propertyId:f.property.id,updatedAt:item.updatedAt},{item}));
 assert.throws(await replay(f,f.worker,'PUT',path,{updatedAt:item.updatedAt},{item}),e=>e.status===403);
 assert.throws(await replay(f,{...f.manager,permissions:['workspace.read']},'PUT',path,{updatedAt:item.updatedAt},{item}),e=>e.status===403);
 assert.throws(await replay(f,f.manager,'PUT',path,{updatedAt:item.updatedAt},{item:{...item,propertyId:f.other.id,unitId:null}}),e=>e.status===403);
});

test('Reading review/photo and document-version receipts require their current meter/document permissions',async(t)=>{
 const f=fixture();t.after(f.cleanup);const now=new Date(),month=now.toISOString().slice(0,7),period=saveReadingPeriod(f.db,f.manager,{propertyId:f.property.id,name:'Текущий месяц',startsOn:month+'-01',endsOn:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,0)).toISOString().slice(0,10),photoRequired:false,thresholdPercent:20});
 const meter=saveOperation(f.db,f.manager,'meters',null,{propertyId:f.property.id,unitId:f.unit.id,name:'Вода',initialValue:10,tariff:0,resource:'water',active:true,responsibleId:f.worker.id}),row=submitReading(f.db,f.manager,{meterId:meter.id,periodId:period.id,value:20,accountId:null,photoDocumentId:null});
 assert.doesNotThrow(await replay(f,f.manager,'POST','/api/readings/submissions/'+row.id+'/review',{updatedAt:row.updatedAt},{item:row}));
 assert.throws(await replay(f,{...f.manager,permissions:['workspace.read']},'POST','/api/readings/submissions/'+row.id+'/review',{updatedAt:row.updatedAt},{item:row}),e=>e.status===403);
 assert.throws(await replay(f,f.worker,'PUT','/api/readings/submissions/'+row.id+'/photo',{updatedAt:row.updatedAt},{item:row}),e=>e.status===403);
 assert.throws(await replay(f,{...f.manager,permissions:['workspace.read','readings.review','documents.read']},'PUT','/api/readings/submissions/'+row.id+'/photo',{updatedAt:row.updatedAt,photo:{}},{item:row}),e=>e.status===403);
 const doc=registerDocument(f.db,f.manager,{name:'Инструкция',category:'instruction',mimeType:'application/pdf',links:[{entityType:'equipment',entityId:saveOperation(f.db,f.manager,'equipment',null,{propertyId:f.property.id,unitId:f.unit.id,name:'Щит',type:'electrical',status:'active'}).id,phase:'general'}]},'instructions.pdf',10);
 assert.doesNotThrow(await replay(f,f.manager,'POST','/api/documents/'+doc.id+'/versions',{}, {item:doc}));assert.throws(await replay(f,{...f.manager,permissions:['workspace.read']},'POST','/api/documents/'+doc.id+'/versions',{}, {item:doc}),e=>e.status===403);
});

test('Atomic reading photo correction restores all rows on storage rejection and denies a worker before any file write',async t=>{
 const f=offlineFieldFixture();t.after(f.cleanup);const before=structuredClone(f.db.data);let writes=0;
 const fileStorage={keyFor:(_kind,name)=>name,put:async()=>{writes++;throw Object.assign(new Error('Scanner unavailable'),{code:'FILE_SCAN_UNAVAILABLE',status:503});},delete:async()=>{}};
 const args={db:f.db,actor:f.manager,id:f.reading.id,body:{updatedAt:f.reading.updatedAt,reason:'Читаемая фотография',photo:f.photo},fileStorage,sanitizeFilename:name=>name};
 await assert.rejects(correctReadingWithPhoto(args),error=>error.code==='FILE_SCAN_UNAVAILABLE');assert.equal(writes,1);assert.deepEqual(f.db.data,before);
 await assert.rejects(correctReadingWithPhoto({...args,actor:f.worker}),error=>error.status===403);assert.equal(writes,1);assert.deepEqual(f.db.data,before);
});
