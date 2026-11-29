import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fixture} from '../fixtures.mjs';
import {postgresFixture} from './helpers.mjs';
import {createIndexedSearchRepository,indexedSearchStatement} from '../../apps/api/src/persistence/indexed-search.js';
import {contextCan} from '../../apps/api/src/domain/context-access.js';

test('Real indexed search preserves Russian literal/prefix matching and current ticket/party/property scope; plans use search indexes',{timeout:180000},async(t)=>{
  if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
  const f=fixture();t.after(f.cleanup);const tenant=f.db.getTenantPortalUser(f.tenant.id);
  const own=f.db.createTicket({unitId:f.unit.id,tenantId:f.tenant.id,leaseId:f.lease.id,assignedTo:f.worker.id,createdBy:f.manager.id,category:'other',priority:'medium',title:'Кварцлампа осмотр',description:'Проверка освещения'});
  const foreign=f.db.createTicket({unitId:f.otherUnit.id,tenantId:f.tenant.id,leaseId:f.otherLease.id,createdBy:f.admin.id,category:'other',priority:'medium',title:'Кварцлампа чужая',description:'Другой объект'});
  const wildcard=f.db.createTicket({unitId:f.unit.id,createdBy:f.manager.id,category:'other',priority:'medium',title:'Осмотр 100%_готовности',description:'Буквальные символы'});
  const yo=f.db.createTicket({unitId:f.unit.id,createdBy:f.manager.id,category:'other',priority:'medium',title:'Ёлка у входа',description:'Осмотр территории'});
  const pg=await postgresFixture(f.db.data);t.after(pg.cleanup);
  // Until parent mounts033, apply ONLY this new additive candidate to this
  // disposable fixture. The original/shared/prod databases are never touched.
  if(!(await pg.pool.query("SELECT 1 FROM warehouse.schema_migrations WHERE name='033-indexed-search.sql'")).rowCount)await pg.pool.query(fs.readFileSync(new URL('../../apps/api/src/persistence/migrations/033-indexed-search.sql',import.meta.url),'utf8'));
  await pg.pool.query(`INSERT INTO warehouse.tickets(id,number,property_id,unit_id,created_by,assigned_to,title,description,category,priority,status,created_at,updated_at) SELECT 'search-perf-'||i,'SD-PERF-'||i,$1,$2,$3,NULL,CASE WHEN i=9999 THEN 'ЗефирКварц проверка' ELSE 'Плановый осмотр '||i END,'Обычная проверка','other','medium','new',now(),now() FROM generate_series(1,10000)i`,[f.property.id,f.unit.id,f.manager.id]);
  await pg.pool.query(`INSERT INTO warehouse.properties(id,name,address,warehouse_class,total_area,rentable_area) SELECT 'search-property-'||i,CASE WHEN i=9999 THEN 'Рубинкварц' ELSE 'Склад '||i END,'Москва','A',1000,900 FROM generate_series(1,10000)i`);
  await pg.pool.query(`INSERT INTO warehouse.tenants(id,name,inn,phone) SELECT 'search-tenant-'||i,CASE WHEN i=9999 THEN 'ЯнтарьКварц' ELSE 'Компания '||i END,'99000'||lpad(i::text,5,'0'),'+7900'||lpad(i::text,7,'0') FROM generate_series(1,10000)i`);
  await pg.pool.query('ANALYZE warehouse.tickets;ANALYZE warehouse.properties;ANALYZE warehouse.users;ANALYZE warehouse.tenants;ANALYZE warehouse.units');
  const client=await pg.pool.connect();await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try{
  const repo=createIndexedSearchRepository({readClient:()=>client});
  const call=(actor,kind,q)=>repo.indexedSearch(actor,{kind,q});
  const ownResult=await call(f.manager,'tickets','КВАРЦЛАМПА');assert.ok(ownResult.ids.includes(own.id));assert.ok(!ownResult.ids.includes(foreign.id));
  assert.ok((await call(f.admin,'tickets','Кварцлампа')).ids.includes(foreign.id));
  assert.deepEqual((await call(f.worker,'tickets','Кварцлампа')).ids,[own.id]);
  assert.equal(contextCan(f.db,f.worker,'workspace.read','tickets',foreign.id),false);
  assert.deepEqual((await call(f.manager,'tickets','100%_')).ids,[wildcard.id]);
  assert.deepEqual((await call(f.manager,'tickets',"' OR 1=1 --")).ids,[]);
  assert.ok((await call(f.manager,'tickets','ЭЛ')).ids.includes(own.id),'Short prefix matches assigned visible name');
  assert.deepEqual((await call(f.worker,'tickets',f.tenant.phone)).ids,[],'Private party phone is not a ticket-search side channel');
  assert.ok((await call(f.manager,'tenants',f.tenant.inn)).ids.includes(f.tenant.id));
  assert.ok((await call(tenant,'tickets','Кварцлампа')).ids.includes(own.id));
  assert.deepEqual((await call(f.manager,'properties','Объект Б')).ids,[]);
  assert.ok((await call(f.manager,'properties','ОБЪЕКТ А')).ids.includes(f.property.id));
  assert.deepEqual((await call(f.admin,'properties','РУБИНКВАРЦ')).ids,['search-property-9999']);
  for(const q of ['ЗефирКварц','зефиркварц','ЗЕФИРКВАРЦ'])assert.deepEqual((await call(f.manager,'tickets',q)).ids,['search-perf-9999']);
  for(const q of ['Ёлка','елка','ёлка','Ёл','ёл','ел'])assert.ok((await call(f.manager,'tickets',q)).ids.includes(yo.id));
  const broad=await call(f.manager,'tickets','Плановый');assert.equal(broad.ids.length,5000);assert.equal(broad.truncated,true);assert.equal(broad.totalAtLeast,5001);
  const evidence=[],dir=fs.mkdtempSync(path.resolve('.local/indexed-search-proof-'));
  for(const [kind,q,target,index] of [['tickets','зефиркварц','tickets','tickets_search_trgm'],['properties','рубинкварц','properties','properties_search_trgm'],['tenants','янтарькварц','tenants','tenants_search_trgm']]){
    const result=await client.query('EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) '+indexedSearchStatement(kind),[f.admin.id,f.admin.role,new Date().toISOString().slice(0,10),kind==='tenants'?'finance.read':'workspace.read',q]);
    const plan=result.rows[0]['QUERY PLAN'][0],walk=(p)=>[p,...(p.Plans??[]).flatMap(walk)],nodes=walk(plan.Plan);
    fs.writeFileSync(path.join(dir,`${kind}-plan.private.json`),JSON.stringify(plan,null,2));
    assert.ok(nodes.some((n)=>n['Index Name']===index&&n['Actual Loops']>0),`${kind} executes ${index}`);
    assert.ok(!nodes.some((n)=>n['Node Type']==='Seq Scan'&&n['Relation Name']===target&&n['Actual Loops']>0),`${kind} avoids executed full target-table scan`);
    evidence.push({kind,planningMs:plan['Planning Time'],executionMs:plan['Execution Time'],indexes:nodes.map(n=>n['Index Name']).filter(Boolean),actualRows:plan.Plan['Actual Rows'],noTargetSeqScan:true});
  }
  fs.writeFileSync(path.join(dir,'result.private.json'),JSON.stringify({passed:true,scope:'Own PostgreSQL fixture,10000tickets+10000properties+10000parties,realEXPLAIN ANALYZE; no production load/SLA claim',evidence},null,2));console.log('Evidence directory: '+dir);
  }finally{await client.query('ROLLBACK').catch(()=>{});client.release();}
});
