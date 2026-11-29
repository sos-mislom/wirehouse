import crypto from 'node:crypto';
import {fixture} from './fixtures.mjs';
import {saveSource,saveAccount,saveExternalLink} from '../apps/api/src/domain/accounting.js';
import {saveOperation} from '../apps/api/src/operations.js';
import {saveReadingPeriod,submitReading} from '../apps/api/src/domain/readings.js';

export function reportExportFixture(){
 const f=fixture(),tenantUser=f.db.getTenantPortalUser(f.tenant.id),source=saveSource(f.db,f.admin,null,{name:'Бухгалтерия Север',environment:'test',active:true});
 const now=new Date(),month=now.toISOString().slice(0,7);
 const period=saveReadingPeriod(f.db,f.manager,{propertyId:f.property.id,name:'Показания за '+month,startsOn:month+'-01',endsOn:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,0)).toISOString().slice(0,10),photoRequired:false,thresholdPercent:20});
 const meter=saveOperation(f.db,f.manager,'meters',null,{propertyId:f.property.id,unitId:f.unit.id,name:'Вода 101',scope:'individual',resource:'water',initialValue:10,coefficient:2,tariff:0,responsibleId:f.worker.id,active:true});
 const account=saveAccount(f.db,null,{sourceId:source.id,leaseId:f.lease.id,externalId:'account-101',number:'001-101',status:'active',validFrom:f.lease.start_date,validTo:null});
 saveExternalLink(f.db,{sourceId:source.id,entityType:'meters',externalId:'water-101',localId:meter.id,version:1});
 const submission=submitReading(f.db,tenantUser,{meterId:meter.id,periodId:period.id,value:20,accountId:account.id,photoDocumentId:null});
 const report={id:crypto.randomUUID(),sourceId:source.id,kind:'bootstrap',runId:crypto.randomUUID(),status:'differences',payloadHash:'a'.repeat(64),createdBy:f.admin.id,createdAt:new Date().toISOString(),report:{issueCount:70,issues:Array.from({length:70},(_,i)=>({reason:'snapshot_missing',kind:'units',externalId:'room-'+i}))}};
 f.db.data.integration_reports.push(report);
 const ticket=f.db.createTicket({unitId:f.unit.id,createdBy:f.manager.id,assignedTo:f.worker.id,category:'other',priority:'medium',title:'Осмотр ворот',description:'Проверить автоматику',sourceChannel:'phone'});
 for(let i=0;i<16;i++)f.db.createUser({fullName:'Мастер '+String(i+1).padStart(2,'0'),email:`export-worker-${i}@example.test`,phone:'+7999111'+String(i).padStart(4,'0'),password:'test-password-123',role:'worker',propertyId:f.property.id});
 return{...f,tenantUser,source,period,meter,account,submission,report,ticket};
}
