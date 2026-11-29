import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from '../fixtures.mjs';
import {startBusinessHttp} from './http-fixture.mjs';
import {fixtureSessionId,createFixtureAccessToken} from '../session-fixtures.mjs';

test('Indexed HTTP search uses current SQL sessions and scoped IDs without loading a business snapshot',{timeout:180000},async(t)=>{
 if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
 const f=fixture();t.after(f.cleanup);
 const own=f.db.createTicket({unitId:f.unit.id,createdBy:f.manager.id,assignedTo:f.worker.id,category:'other',priority:'medium',title:'Ёлка и фонарь',description:'Проверка территории'});
 const foreign=f.db.createTicket({unitId:f.otherUnit.id,createdBy:f.admin.id,category:'other',priority:'medium',title:'Ёлка чужая',description:'Другой объект'});
 const {call,pg,base,secret}=await startBusinessHttp(t,f);
 const q=(kind,value,prefix='/api')=>`${prefix}/search?kind=${kind}&q=${encodeURIComponent(value)}`;
 assert.equal((await call(q('tickets','елка'))).status,401);
 const before=(await pg.pool.query('SELECT count(*)::int n FROM warehouse.audit_log')).rows[0].n;
 for(const value of ['ёлка','ЕЛКА','Ёл'])assert.deepEqual((await call(q('tickets',value),f.manager)).body.ids,[own.id]);
 assert.deepEqual((await call(q('tickets','елка','/api/v1'),f.worker)).body.ids,[own.id]);
 assert.ok((await call(q('tickets','елка'),f.admin)).body.ids.includes(foreign.id));
 assert.equal((await call(q('tenants',f.tenant.name),f.worker)).status,403);
 assert.deepEqual((await call(q('properties',f.other.name),f.manager)).body.ids,[]);
 assert.deepEqual((await call(q('tickets',"' OR 1=1 --"),f.manager)).body.ids,[]);
 assert.equal((await call(q('wrong','text'),f.manager)).status,400);
 assert.equal((await call(q('tickets','x'.repeat(301)),f.manager)).status,400);
 assert.equal((await pg.pool.query('SELECT count(*)::int n FROM warehouse.audit_log')).rows[0].n,before,'Read-only search does not write audit/business rows');
 // Generic loadRows reads audit history. Search must stay responsive while
 // that unrelated table is locked, because only its SQL scope is loaded.
 const held=await pg.pool.connect();
 try{await held.query('BEGIN');await held.query('LOCK warehouse.audit_log IN ACCESS EXCLUSIVE MODE');
 const reply=await fetch(base+q('tickets','елка'),{headers:{Authorization:`Bearer ${createFixtureAccessToken({sub:f.manager.id,role:f.manager.role},secret)}`},signal:AbortSignal.timeout(3000)});
 assert.equal(reply.status,200);assert.deepEqual((await reply.json()).ids,[own.id]);
 }finally{await held.query('ROLLBACK');held.release();}
 await pg.pool.query('UPDATE warehouse.auth_sessions SET revoked_at=now() WHERE id=$1',[fixtureSessionId(f.manager.id)]);
 assert.equal((await call(q('tickets','елка'),f.manager)).status,401,'Revocation is checked on each SQL route request');
});
