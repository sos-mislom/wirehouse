import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from '../fixtures.mjs';
import {postgresFixture} from './helpers.mjs';
import {startBusinessHttp} from './http-fixture.mjs';
import {createBackgroundJobsRepository} from '../../apps/api/src/persistence/background-jobs.js';
import {createBackgroundJobsService} from '../../apps/api/src/services/background-jobs.js';

test('Durable SQL job leases preserve truthful success/failure/history and never rewrite business data',{timeout:120000},async(t)=>{
  if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
  const f=fixture();t.after(f.cleanup);const pg=await postgresFixture(f.db.data);t.after(pg.cleanup);
  const before=await pg.readState(),one=createBackgroundJobsRepository(pg.pool),two=createBackgroundJobsRepository(pg.pool);
  const claimed=await one.claimBackgroundJob('maintenance');assert.ok(claimed);assert.equal(await two.claimBackgroundJob('maintenance'),null);
  let view=(await one.listBackgroundJobs())[0];assert.equal(view.status,'running');assert.equal(view.inflight,true);assert.equal(view.lastSuccessAt,null);assert.equal(view.skippedCount,1);
  assert.equal(await one.heartbeatBackgroundJob(claimed),true);assert.equal(await one.finishBackgroundJob(claimed),true);
  view=(await one.listBackgroundJobs())[0];assert.equal(view.status,'succeeded');assert.ok(view.lastSuccessAt);const success=view.lastSuccessAt;
  const service=createBackgroundJobsService(two);await assert.rejects(service.run('maintenance',async()=>{throw new Error('Do not persist private@example.test or any raw provider text');}));
  view=(await one.listBackgroundJobs())[0];assert.equal(view.status,'failed');assert.equal(view.lastSuccessAt,success);assert.ok(view.lastFailureAt);assert.equal(view.lastFailureCode,'JOB_EXECUTION_FAILED');assert.equal(view.consecutiveFailures,1);
  const expired=await one.claimBackgroundJob('maintenance');await pg.pool.query(`UPDATE warehouse.background_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE name='maintenance'`);
  const resumed=await two.claimBackgroundJob('maintenance');assert.ok(resumed);assert.notEqual(resumed.runId,expired.runId);assert.equal(await one.finishBackgroundJob(expired),false);
  const history=await one.backgroundJobHistory('maintenance');assert.ok(history.some((r)=>r.id===expired.runId&&r.status==='lease_expired'));assert.equal(JSON.stringify(history).includes('private@example.test'),false);
  assert.equal(await two.finishBackgroundJob(resumed),true);view=(await one.listBackgroundJobs())[0];assert.equal(view.consecutiveFailures,0);assert.equal(view.inflight,false);assert.equal(view.lastFailureCode,'JOB_LEASE_EXPIRED');
  assert.deepEqual(await pg.readState(),before,'Operational job data is not a business snapshot');
});
test('Actual startup jobs and readonly admin journal are observable; tenant cannot inspect operator history',{timeout:150000},async(t)=>{
  if(!process.env.TEST_POSTGRES_URL)return t.skip('TEST_POSTGRES_URL is required');
  const f=fixture();t.after(f.cleanup);const tenant=f.db.getTenantPortalUser(f.tenant.id),{call,pg,base}=await startBusinessHttp(t,f);
  const result=await call('/api/background-jobs',f.admin);assert.equal(result.status,200,JSON.stringify(result.body));assert.ok(result.body.items.some((j)=>j.name==='maintenance'&&j.lastSuccessAt));assert.ok(result.body.items.some((j)=>j.name==='observability'&&j.lastSuccessAt));
  assert.equal((await call('/api/background-jobs',tenant)).status,403);
  assert.equal((await call('/api/background-jobs?name=not_registered',f.admin)).status,400);
  const history=await call('/api/background-jobs?name=maintenance',f.admin);assert.equal(history.status,200);assert.ok(history.body.history.some((j)=>j.status==='succeeded'));
  const {rows:before}=await pg.pool.query('SELECT * FROM warehouse.background_jobs ORDER BY name');
  await call('/api/background-jobs',f.admin);await call('/api/background-jobs?name=maintenance',f.admin);assert.equal((await fetch(base+'/health')).status,200);
  const {rows:after}=await pg.pool.query('SELECT * FROM warehouse.background_jobs ORDER BY name');assert.deepEqual(after,before,'Reading the monitor must not create a successful run');
});
