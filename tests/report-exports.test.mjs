import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import ExcelJS from 'exceljs';
import {fixture} from './fixtures.mjs';
import {buildReportFile} from '../apps/api/src/services/report-file.js';
import {exportReport} from '../apps/api/src/domain/report-exports.js';
import {accessReportAssignments} from '../apps/api/src/domain/access-report.js';
import {saveAssignment} from '../apps/api/src/domain/context-access.js';
import {saveOperation} from '../apps/api/src/operations.js';
import {saveReadingPeriod,submitReading,readingsWorkspace,reviewReading} from '../apps/api/src/domain/readings.js';

test('Real CSV and XLSX preserve numeric/boolean/newline cells and neutralize formula text including headers',async()=>{
 const data={title:'Отчёт',columns:[{key:'text',label:'=Заголовок'},{key:'number',label:'Число'},{key:'boolean',label:'Признак'}],rows:[{text:'\t=1+1;"текст"\nстрока',number:0,boolean:false},{text:'+79990000101',number:-12.5,boolean:true}]};
 const csv=await buildReportFile({...data,format:'csv'});assert.ok(csv.content.toString('utf8').startsWith('\uFEFF'));const imported=new ExcelJS.Workbook();const sheet=await imported.csv.read(Readable.from([csv.content]),{parserOptions:{delimiter:';'}});
 assert.equal(sheet.getCell('A1').value,"'=Заголовок");assert.equal(sheet.getCell('A2').value,"'\t=1+1;\"текст\"\nстрока");assert.equal(sheet.getCell('A3').value,"'+79990000101");
 const xlsx=await buildReportFile({...data,format:'xlsx'}),book=new ExcelJS.Workbook();await book.xlsx.load(xlsx.content);const actual=book.worksheets[0];assert.equal(actual.getCell('A2').value,data.rows[0].text);assert.equal(actual.getCell('A2').type,ExcelJS.ValueType.String);assert.equal(actual.getCell('B2').value,0);assert.equal(actual.getCell('B3').value,-12.5);assert.equal(actual.getCell('C2').value,false);assert.ok(xlsx.content.subarray(0,2).equals(Buffer.from('PK')));
});
test('Access projection preserves self/admin policy, financial hiding and lease-capped effective period',async(t)=>{
 const f=fixture();t.after(f.cleanup);const user=f.db.getTenantPortalUser(f.tenant.id);f.db.data.user_assignments=f.db.data.user_assignments.filter(a=>a.userId!==user.id);
 const grant=saveAssignment(f.db,f.admin,null,{userId:user.id,businessRole:'owner',scopeType:'unit',scopeId:f.unit.id,permissions:['workspace.read','tickets.write'],validFrom:'2020-01-01',validTo:null,retainHistory:true,reason:'Собственник'});
 const own=accessReportAssignments(f.db,user);assert.equal(own.length,1);assert.equal(own[0].report.phone,user.phone);assert.equal(own[0].report.tenantName,null);assert.ok(!JSON.stringify(own).includes('password_hash'));assert.equal(accessReportAssignments(f.db,f.admin).find(a=>a.id===grant.id).report.tenantName,f.tenant.name);
 const file=await exportReport(f.db,user,'access',{format:'xlsx',ids:[grant.id],columns:['user','party','period'],query:'',filters:{}});const book=new ExcelJS.Workbook();await book.xlsx.load(file.content);assert.equal(book.worksheets[0].getCell('B2').value,'');
 await assert.rejects(exportReport(f.db,user,'access',{format:'csv',ids:[f.db.data.user_assignments.find(a=>a.userId===f.manager.id).id],columns:['user'],query:'',filters:{}}),e=>e.status===403);
 await assert.rejects(exportReport(f.db,f.admin,'access',{format:'csv',ids:[grant.id],columns:['password_hash'],query:'',filters:{}}),e=>e.code==='REPORT_COLUMNS_INVALID');
 const raw=f.db.data.user_assignments.find(a=>a.id===grant.id);raw.businessRole='tenant';raw.scopeType='lease';raw.scopeId=f.lease.id;f.db.getById('leases',f.lease.id).end_date='2025-12-31';assert.equal(accessReportAssignments(f.db,f.admin).find(a=>a.id===grant.id).report.effectiveValidTo,'2025-12-31');assert.equal(accessReportAssignments(f.db,user)[0].report.state,'history');
});
test('Coefficient-weighted consumption compares like quantities and remains canonical in UI/export history',async(t)=>{
 const f=fixture();t.after(f.cleanup);const current=new Date(),month=current.toISOString().slice(0,7),last=new Date(Date.UTC(current.getUTCFullYear(),current.getUTCMonth()-1,1)).toISOString().slice(0,7);
 const period=saveReadingPeriod(f.db,f.manager,{propertyId:f.property.id,name:'Ноябрь',startsOn:month+'-01',endsOn:new Date(Date.UTC(current.getUTCFullYear(),current.getUTCMonth()+1,0)).toISOString().slice(0,10),status:'open',photoRequired:false,thresholdPercent:20});
 const make=name=>{const meter=saveOperation(f.db,f.manager,'meters',null,{propertyId:f.property.id,unitId:f.unit.id,name,resource:'water',initialValue:100,coefficient:2,tariff:0,active:true});f.db.data.resource_readings.push({id:'previous-'+meter.id,meterId:meter.id,period:last,value:110,consumption:20,createdAt:last+'-10T10:00:00Z'});return meter;};
 const first=make('Вода 101'),second=make('Вода 102');const one=submitReading(f.db,f.manager,{meterId:first.id,periodId:period.id,value:120,accountId:null,photoDocumentId:null});assert.equal(one.anomaly,false,'raw10 × coefficient2 equals previous consumption20');
 const changed=submitReading(f.db,f.manager,{meterId:second.id,periodId:period.id,value:130,accountId:null,photoDocumentId:null});assert.equal(changed.anomaly,true,'weighted40 differs from previous20');
 let shown=readingsWorkspace(f.db,f.manager).submissions.find(s=>s.id===one.id);assert.equal(shown.rawDelta,10);assert.equal(shown.consumption,20);
 reviewReading(f.db,f.manager,one.id,{updatedAt:one.updatedAt,accepted:true,reason:''});f.db.getById('meters',first.id).coefficient=3;delete f.db.getById('reading_submissions',one.id).meterSpecification;shown=readingsWorkspace(f.db,f.manager).submissions.find(s=>s.id===one.id);assert.equal(shown.consumption,20,'legacy accepted submission uses its separate immutable meter/month fact rather than a later coefficient');
 const file=await exportReport(f.db,f.manager,'readings',{format:'xlsx',ids:[one.id],columns:['value'],query:'',filters:{status:'accepted'}}),book=new ExcelJS.Workbook();await book.xlsx.load(file.content);assert.equal(book.worksheets[0].getCell('C2').value,20);
});
