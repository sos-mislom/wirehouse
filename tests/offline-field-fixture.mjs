import fs from 'node:fs';
import path from 'node:path';
import {fixture} from './fixtures.mjs';
import {saveOperation} from '../apps/api/src/operations.js';
import {saveReadingPeriod,submitReading} from '../apps/api/src/domain/readings.js';
import {registerDocument} from '../apps/api/src/domain/documents.js';
export function offlineFieldFixture(){
 const f=fixture(),now=new Date(),month=now.toISOString().slice(0,7),today=now.toISOString().slice(0,10);
 const ticket=f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,createdBy:f.manager.id,assignedTo:f.worker.id,title:'Осмотр ворот',description:'Проверить автоматику',category:'other',priority:'medium'});
 const equipment=saveOperation(f.db,f.manager,'equipment',null,{propertyId:f.property.id,unitId:f.unit.id,name:'Ворота на рампе',type:'gate',status:'active',responsibleId:f.worker.id});
 const meter=saveOperation(f.db,f.manager,'meters',null,{propertyId:f.property.id,unitId:f.unit.id,name:'Вода у входа',resource:'water',initialValue:10,tariff:0,active:true,responsibleId:f.worker.id});
 const period=saveReadingPeriod(f.db,f.manager,{propertyId:f.property.id,name:'Текущий месяц',startsOn:month+'-01',endsOn:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,0)).toISOString().slice(0,10),photoRequired:false,thresholdPercent:20});
 const reading=submitReading(f.db,f.manager,{meterId:meter.id,periodId:period.id,value:20,accountId:null,photoDocumentId:null});
 const original=Buffer.from('Порядок осмотра ворот\nОтключить питание перед осмотром.\n','utf8');
 const document=registerDocument(f.db,f.manager,{name:'Порядок осмотра ворот',category:'instruction',mimeType:'text/plain',links:[{entityType:'equipment',entityId:equipment.id,phase:'general'}]},'instructions.txt',original.length);
 fs.mkdirSync(path.join(f.dir,'documents'),{recursive:true});fs.writeFileSync(path.join(f.dir,'documents','instructions.txt'),original);
 const photoBytes=fs.readFileSync('docs/demo-2026-11-05/Фото счётчика — 226.492.jpg'),photo={fileName:'water-meter.jpg',mimeType:'image/jpeg',contentBase64:photoBytes.toString('base64')};
 return{...f,ticket,equipment,meter,period,reading,document,photo,photoBytes,today};
}
