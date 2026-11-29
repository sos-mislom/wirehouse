import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileAccountingSource, reconciliationDue } from '../apps/api/src/domain/accounting-reconciliation.js';
import { inspectAccountingBootstrap } from '../apps/api/src/domain/accounting-bootstrap-report.js';
import { applySourceLifecycle, assertSourceContextActive } from '../apps/api/src/domain/accounting-lifecycle.js';
import { integrationIssueLabel } from '../apps/api/src/domain/integration-shared.js';
import { readIntegrationCircuit, recordIntegrationFailure, recordIntegrationSuccess, claimIntegrationProbe, configureIntegrationCircuit, callWithIntegrationCircuit } from '../apps/api/src/domain/integration-circuit.js';

const SOURCE = 'c9b0ca52-073d-463c-96fd-75958d918d42';
const AT = '2026-11-29T14:00:00.000Z';
const TENANT = { externalId:'party1', version:1, name:'Северная логистика', inn:'', contactName:'Ирина Орлова', phone:'+79990000001', email:'' };
const input = (items = [TENANT]) => ({ schemaVersion:1, runId:'b107b87b-fe55-4917-afae-8f6434f693ca', capturedAt:AT, completeKinds:['tenants'], items:items.map(payload => ({ kind:'tenants', payload })) });
function database() {
  return { data:{ accounting_sources:[{id:SOURCE,active:true}], integration_reports:[], integration_circuits:[], external_links:[{id:'link1',sourceId:SOURCE,entityType:'tenants',externalId:'party1',localId:'tenant1',version:1,syncMode:'master',sourceSnapshot:structuredClone(TENANT),sourceDeleted:false}], tenants:[{id:'tenant1',phone:TENANT.phone}], users:[], leases:[], units:[], properties:[{id:'property1'}], personal_accounts:[], account_statements:[], user_assignments:[], meters:[], tickets:[] }, transaction(fn) { const before=structuredClone(this.data); try {return fn();} catch(error) {this.data=before;throw error;} } };
}
test('full reconciliation detects dropped versions/content and replays immutable reports without modifying canonical data', () => {
  const db=database(), before=structuredClone(db.data.tenants);
  const receipt=reconcileAccountingSource(db,SOURCE,input(),{at:AT});
  assert.equal(receipt.item.status,'ok'); assert.equal(reconcileAccountingSource(db,SOURCE,input(),{at:AT}).duplicate,true);
  assert.throws(()=>reconcileAccountingSource(db,SOURCE,input([{...TENANT,name:'Другое значение'}]),{at:AT}),{code:'REPORT_REPLAY_CONFLICT'});
  const changed=input([{...TENANT,version:2,name:'Северная логистика и склад'}]); changed.runId='d79b4593-c6ae-478c-82ae-71bb69f88f34';
  const report=reconcileAccountingSource(db,SOURCE,changed,{at:AT}).item;
  assert.deepEqual(report.report.issues.map(row=>row.reason),['version_behind','snapshot_mismatch']);
  assert.deepEqual(report.report.issues[1].fields,['name']); assert.deepEqual(db.data.tenants,before);
  assert.equal(JSON.stringify(report).includes(TENANT.phone),false);
});
test('omission is an administrator discrepancy, never an implicit tombstone; duplicate scope fails atomically', () => {
  const db=database(); const receipt=reconcileAccountingSource(db,SOURCE,input([]),{at:AT});
  assert.equal(receipt.item.report.issues[0].reason,'missing_in_native'); assert.equal(db.data.external_links[0].sourceDeleted,false);
  const before=db.data.integration_reports.length, invalid=input([TENANT,TENANT]); invalid.runId='effaab9d-343e-44a3-916c-11dc05b3aaf3';
  assert.throws(()=>reconcileAccountingSource(db,SOURCE,invalid,{at:AT}),{code:'DUPLICATE_EXTERNAL_ID'}); assert.equal(db.data.integration_reports.length,before);
  assert.equal(reconciliationDue(db,SOURCE,'2026-12-01T14:00:00.000Z'),true);
});
test('bootstrap reports normalized duplicate phones and user-unit mismatches without granting or merging access', () => {
  const db=database();
  db.data.tenants.push({id:'tenant2',phone:'89990000001'});
  db.data.external_links.push({...db.data.external_links[0],id:'link2',localId:'tenant2',externalId:'party2',sourceSnapshot:{...TENANT,externalId:'party2',phone:'89990000001'}});
  db.data.users.push({id:'user1',tenant_id:'tenant1',role:'tenant',phone:TENANT.phone,is_active:1});
  db.data.units.push({id:'unit2',property_id:'property1'});
  db.data.leases.push({id:'lease2',tenant_id:'tenant2',unit_id:'unit2',stage:'active',start_date:'2026-01-01',end_date:'2027-01-01'});
  db.data.user_assignments.push({id:'assignment1',userId:'user1',businessRole:'tenant',scopeType:'unit',scopeId:'unit2',origin:'manual',validFrom:'2026-01-01'});
  const before=structuredClone(db.data), report=inspectAccountingBootstrap(db,SOURCE,{at:AT});
  assert.ok(report.issues.some(row=>row.reason==='duplicate_tenant_phone')); assert.ok(report.issues.some(row=>row.reason==='user_unit_owner_mismatch'));
  assert.equal(report.automaticMerges,0); assert.equal(report.accessChanges,0); assert.deepEqual(db.data,before);
  assert.equal(JSON.stringify(report).includes('+79990000001'),false);
});
test('source tombstone preserves historical links and only master authority deactivates new operations', () => {
  const db=database(), link=db.data.external_links[0]; db.data.tickets.push({id:'ticket1',tenant_id:'tenant1'});
  applySourceLifecycle(link,{deleted:true},AT);
  assert.throws(()=>assertSourceContextActive(db,{tenantId:'tenant1'}),{code:'SOURCE_ENTITY_DEACTIVATED'});
  assert.equal(db.data.tickets[0].tenant_id,'tenant1'); assert.equal(db.data.tenants[0].id,'tenant1');
  link.syncMode='reference'; assert.doesNotThrow(()=>assertSourceContextActive(db,{tenantId:'tenant1'}));
  applySourceLifecycle(link,{deleted:false},AT); assert.equal(link.sourceDeletedAt,null);
});
test('administrator report labels show actual company/account names without changing immutable issues', () => {
  const db=database();db.data.tenants[0].name='Северная логистика';
  const issue={reason:'contact_phone_missing',tenantId:'tenant1',externalId:'party1'}, before=structuredClone(issue);
  assert.equal(integrationIssueLabel(db,SOURCE,issue),'Северная логистика');
  assert.equal(integrationIssueLabel(db,SOURCE,{kind:'tenants',externalId:'party1'}),'Северная логистика');
  db.data.personal_accounts.push({id:'account1',sourceId:SOURCE,number:'ЛС-1042'});
  db.data.account_statements.push({id:'statement1',sourceId:SOURCE,externalId:'statement-external',accountId:'account1',period:'2026-11'});
  assert.equal(integrationIssueLabel(db,SOURCE,{kind:'statements',externalId:'statement-external'}),'ЛС-1042 · 2026-11');
  assert.equal(integrationIssueLabel(db,'foreign-source',{kind:'statements',externalId:'statement-external'}),'');
  assert.deepEqual(issue,before);
});
test('1C and provider circuits have independent thresholds, single half-open probe, recovery, and event deduplication', () => {
  const db=database();
  for(let n=0;n<3;n++) recordIntegrationFailure(db,'one_c',SOURCE,{sourceId:SOURCE,code:'NATIVE_OPERATION_FAILED',token:'native-'+n,at:AT});
  assert.equal(readIntegrationCircuit(db,'one_c',SOURCE,SOURCE,AT).state,'open'); assert.equal(readIntegrationCircuit(db,'push','global',null,AT).state,'closed');
  assert.equal(claimIntegrationProbe(db,'one_c',SOURCE,{sourceId:SOURCE,at:AT}).allowed,false);
  const after='2026-11-29T14:01:01.000Z'; assert.equal(claimIntegrationProbe(db,'one_c',SOURCE,{sourceId:SOURCE,at:after}).probe,true);
  assert.equal(claimIntegrationProbe(db,'one_c',SOURCE,{sourceId:SOURCE,at:after}).allowed,false);
  recordIntegrationSuccess(db,'one_c',SOURCE,{sourceId:SOURCE,at:after});
  assert.equal(readIntegrationCircuit(db,'one_c',SOURCE,SOURCE,after).failureCount,0);
  recordIntegrationFailure(db,'one_c',SOURCE,{sourceId:SOURCE,token:'once',at:after}); recordIntegrationFailure(db,'one_c',SOURCE,{sourceId:SOURCE,token:'once',at:after});
  assert.equal(readIntegrationCircuit(db,'one_c',SOURCE,SOURCE,after).failureCount,1);
});
test('external timeout is bounded, sanitized and never retries an uncertain submitted operation', async () => {
  const db=database(); configureIntegrationCircuit(db,{service:'push',scopeKey:'global',sourceId:null,failureThreshold:1,resetAfterMs:60000,timeoutMs:100,version:0},AT);
  let calls=0;
  await assert.rejects(callWithIntegrationCircuit(db,'push','global',async signal=>{calls++; await new Promise(resolve=>signal.addEventListener('abort',resolve)); return 'late';}),{code:'REQUEST_TIMEOUT',outcomeUnknown:true});
  await assert.rejects(callWithIntegrationCircuit(db,'push','global',async()=>{calls++;}),{code:'INTEGRATION_CIRCUIT_OPEN'});
  assert.equal(calls,1); assert.equal(await callWithIntegrationCircuit(db,'sms','global',async()=>42),42);
});

test('a completed provider response is not aborted while durable success bookkeeping is still running', async () => {
  const db=database();configureIntegrationCircuit(db,{service:'push',scopeKey:'global',sourceId:null,failureThreshold:1,resetAfterMs:60000,timeoutMs:100,version:0},AT);
  let signal;
  db.integrationCircuitSuccess=async()=>{await new Promise(resolve=>setTimeout(resolve,180));};
  const response=await callWithIntegrationCircuit(db,'push','global',async providerSignal=>{signal=providerSignal;return new Response('{"accepted":true}');});
  assert.equal(signal.aborted,false);
  assert.deepEqual(await response.json(),{accepted:true});
});
