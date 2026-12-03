import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fixture} from '../fixtures.mjs';
import {startBusinessHttp} from './http-fixture.mjs';
import {ticketSourceLabels} from '../../packages/contracts/src/ticket-sources.ts';

test('Dispatcher registers four manual channels and current-scope filters/history/statistics retain their exact origin',{timeout:180000},async(t)=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=fixture();t.after(f.cleanup);const tenant=f.db.getTenantPortalUser(f.tenant.id);
 f.db.createTicket({unitId:f.otherUnit.id,createdBy:f.admin.id,category:'other',priority:'high',sourceChannel:'email',title:'Чужая заявка',description:'Чужой объект'});
 const {call,pg}=await startBusinessHttp(t,f),ids=[];
 for(const source of ['phone','email','messenger','in_person']){
  const body={unitId:f.unit.id,tenantId:f.tenant.id,assignedTo:f.worker.id,category:'other',priority:'high',sourceChannel:source,title:'Осмотр: '+ticketSourceLabels[source],description:'Проверить состояние освещения'};
  const created=await call('/api/tickets',f.manager,'POST',body,'manual-channel-'+source);assert.equal(created.status,201,JSON.stringify(created.body));const item=created.body.item;ids.push(item.id);assert.equal(item.sourceChannel,source);
  const history=await call(`/api/tickets/${item.id}/history`,f.manager);assert.equal(history.status,200);assert.ok(history.body.items.some(e=>e.type==='created'&&e.reason?.includes(ticketSourceLabels[source])));
  const replay=await call('/api/tickets',f.manager,'POST',body,'manual-channel-'+source);assert.equal(replay.body.item.id,item.id);assert.equal(replay.replayed,'true');
  const query=new URLSearchParams({propertyId:f.property.id,tenantId:f.tenant.id,unitId:f.unit.id,priority:'high',assignedTo:f.worker.id,sourceChannel:source});
  const filtered=await call('/api/tickets?'+query,f.manager);assert.deepEqual(filtered.body.items.map(t=>t.id),[item.id]);
  const report=await call('/api/tickets/oversight?sourceChannel='+source,f.manager);assert.equal(report.status,200);assert.equal(report.body.summary.total,1);assert.equal(report.body.groups.source[0].label,ticketSourceLabels[source]);assert.equal(report.body.groups.assignee[0].total,1);
  assert.equal((await call('/api/tickets',tenant,'POST',{...body,assignedTo:null,leaseId:f.lease.id})).status,403);
  assert.equal((await call('/api/tickets',f.worker,'POST',body)).status,403);
 }
 const report=await call('/api/tickets/oversight',f.manager);assert.equal(report.body.summary.total,4);assert.equal(report.body.groups.source.length,4);assert.equal(report.body.groups.assignee[0].total,4);assert.equal(report.body.groups.assignee[0].new,4);
 assert.equal((await call('/api/tickets/oversight?status=closed',f.manager)).body.summary.total,0);
 assert.equal((await call('/api/tickets?sourceChannel=email&assignedTo=unassigned',f.manager)).body.items.length,0);
 assert.equal((await call('/api/tickets/oversight',f.worker)).status,403);
 const mobile=await call('/api/tickets',tenant,'POST',{
  unitId:f.unit.id,leaseId:f.lease.id,category:'other',priority:'medium',sourceChannel:'android',
  title:'Осмотр из приложения',description:'Проверить окно',});
 assert.equal(mobile.status,201,JSON.stringify(mobile.body));
 const inbox=await call('/api/notifications',f.manager);
 assert.ok(inbox.body.items.some(event=>event.entityId===mobile.body.item.id&&event.type==='ticket_created'));
 const registry=await call('/api/tickets',f.manager);
 assert.equal(registry.status,200);
 for(const id of [...ids,mobile.body.item.id])assert.equal(registry.body.items.filter(ticket=>ticket.id===id).length,1);
 assert.equal(registry.body.items.find(ticket=>ticket.id===mobile.body.item.id).sourceChannel,'android');
 const stored=await pg.pool.query('SELECT id,source_channel FROM warehouse.tickets WHERE id=ANY($1::text[])',[ids]);assert.equal(stored.rowCount,4);
 const dir=fs.mkdtempSync(path.resolve('.local/ticket-channels-pg-'));fs.writeFileSync(path.join(dir,'proof.json'),JSON.stringify({passed:true,channels:['phone','email','messenger','in_person'],ticketIds:ids,exactlyOneEach:true,tenantAndWorkerManualDenied:true,historyAndScopedStatisticsVerified:true},null,2));console.log('Evidence directory: '+dir);
});
