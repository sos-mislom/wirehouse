import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createRentalDataset} from '../scripts/rental-demo/catalog.mjs';
import {contentHash} from '../scripts/rental-demo/identity.mjs';
import {resolveImportedIdentities} from '../scripts/rental-demo/crm-identity.mjs';
import {inspectProductionCollisions,protectedProductionRows,assertProtectedRows,createInactiveProductionSourcesOverApi,productionOrigin} from '../scripts/rental-demo/production-crm.mjs';

test('Production collision report checks phones, email, INN and native master links without merging or rewriting old people',()=>{
  const dataset=createRentalDataset(),person=dataset.records.people.find(row=>row.role==='tenant'),party=dataset.records.tenants[0];
  const state={users:[{id:'existing-user',phone:person.phone,email:person.email}],tenants:[{id:'existing-party',inn:party.inn}],external_links:[{id:'existing-master',externalId:'5A13E5E0-B9BF-4D03-A0E7-01A429978765',entityType:'tenants',sourceId:'old'}]};
  const before=structuredClone(state),report=inspectProductionCollisions(state,dataset,{plannedNativeIds:['5a13e5e0-b9bf-4d03-a0e7-01a429978765']});
  assert.equal(report.passed,false);for(const kind of ['phone','email','inn','native_master_link'])assert.ok(report.issues.some(row=>row.kind===kind));
  assert.equal(report.automaticMerges,0);assert.equal(report.accessChanges,0);assert.deepEqual(state,before);assert.equal(JSON.stringify(report).includes(person.phone),false);
});

test('Protected nonempty production rows are exact; adding new fixture rows never authorizes changing or deleting an old row',()=>{
  const state={users:[{id:'old-user',role:'admin',full_name:'Existing administrator'}],tenants:[{id:'old-party',inn:'123'}]},baseline=protectedProductionRows(state);
  state.users.push({id:'new-user'});assert.doesNotThrow(()=>assertProtectedRows(state,baseline));
  state.tenants[0].inn='changed';assert.throws(()=>assertProtectedRows(state,baseline),/UNRELATED_PRODUCTION_ROW_CHANGED/);
  state.tenants=[];assert.throws(()=>assertProtectedRows(state,baseline),/UNRELATED_PRODUCTION_ROW_CHANGED/);
});

function sourceFixture(){
  const dataset=createRentalDataset(),sourcePlans=dataset.records.accountingSources.map(row=>({sourceLogicalId:row.id,sourceId:'ignored-preallocated-id',organizationId:row.organizationId,name:row.name}));
  const collisionReport=inspectProductionCollisions({},dataset),journal={},requests=[],saved=[];
  const old={id:'old-source',name:'Existing company',environment:'production',active:true},sources=[old];
  const fetchImpl=async(url,options)=>{
    assert.equal(new URL(url).origin,productionOrigin);assert.equal(options.redirect,'error');
    const pathname=new URL(url).pathname;requests.push({pathname,method:options.method});
    if(pathname==='/api/auth/me')return Response.json({user:{id:'actual-admin',role:'admin'}});
    if(pathname==='/api/accounting')return Response.json({sources});
    if(pathname==='/api/accounting/sources'){
      const body=JSON.parse(options.body);assert.equal(body.active,false);assert.equal(body.environment,'production');assert.equal('id'in body,false);
      const item={id:crypto.randomUUID(),...body};sources.push(item);return Response.json({item});
    }
    const source=sources.find(row=>pathname==='/api/accounting/sources/'+row.id+'/token');
    assert.ok(source);return Response.json({token:crypto.randomBytes(32).toString('base64url'),source});
  };
  return {dataset,sourcePlans,collisionReport,journal,requests,saved,sources,fetchImpl,operatorId:'actual-admin',authorization:'private-test-token',persistIntent:async value=>saved.push(structuredClone(value))};
}

test('Production source creation uses actual server UUIDs, retains old sources, starts inactive and never rotates on a confirmed repeat',async()=>{
  const f=sourceFixture(),result=await createInactiveProductionSourcesOverApi(f);
  assert.equal(result.sources.length,2);assert.equal(result.existingSourcesPreserved,true);assert.equal(result.activatedSources,0);
  assert.ok(result.sources.every(row=>row.sourceId!=='ignored-preallocated-id'&&row.active===false));
  assert.equal(f.requests.filter(row=>row.method==='POST').length,4);assert.ok(f.saved.some(row=>row.sources.some(s=>s.status==='create_intent')));assert.ok(f.saved.some(row=>row.sources.some(s=>s.status==='token_intent')));
  await createInactiveProductionSourcesOverApi(f);assert.equal(f.requests.filter(row=>row.method==='POST').length,4);
  assert.equal(JSON.stringify(result).includes('private-test-token'),false);assert.equal(JSON.stringify(result).includes(f.journal.sources[0].token),false);
});

test('An unknown production source create stops permanently for read-only recovery rather than issuing another POST',async()=>{
  const f=sourceFixture(),original=f.fetchImpl;
  f.fetchImpl=async(url,options)=>{const response=await original(url,options);if(new URL(url).pathname==='/api/accounting/sources')throw Error('network response lost');return response;};
  await assert.rejects(createInactiveProductionSourcesOverApi(f),/network response lost/);
  assert.equal(f.sources.length,2);assert.equal(f.journal.sources[0].status,'create_outcome_unknown');
  const calls=f.requests.length;await assert.rejects(createInactiveProductionSourcesOverApi(f),/UNKNOWN_PRODUCTION_SOURCE_OUTCOME/);assert.equal(f.requests.length,calls);
});

test('Production native identity resolution is an explicit environment selection; QA default and source/base/GUID checks stay strict',()=>{
  const sourceId=crypto.randomUUID(),logical=crypto.randomUUID();
  const index={baseIdentityHash:'f'.repeat(64),sources:[{logicalId:logical,organizationNativeId:'native-org'}],entities:[]};
  const sources=[{sourceLogicalId:logical,sourceId,organizationNativeId:'native-org',baseIdentityHash:index.baseIdentityHash}],state={accounting_sources:[{id:sourceId,environment:'production'}],external_links:[]};
  assert.throws(()=>resolveImportedIdentities(index,state,sources),/SOURCE_NATIVE_IDENTITY_MISMATCH/);
  assert.deepEqual(resolveImportedIdentities(index,state,sources,{environment:'production'}),{mapping:{},missing:[]});
  assert.throws(()=>resolveImportedIdentities(index,state,[{...sources[0],baseIdentityHash:'wrong'}],{environment:'production'}),/SOURCE_NATIVE_IDENTITY_MISMATCH/);
  assert.throws(()=>resolveImportedIdentities(index,state,sources,{environment:'other'}),/EXPLICIT_NATIVE_SOURCE_ENVIRONMENT_REQUIRED/);
});
