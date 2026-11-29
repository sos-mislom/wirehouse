/** Root-only production orchestration over a nonempty database.
 * No CLI, fixed OTP, synthetic administrator, environment flip or QA bypass.
 * Native master import precedes local hydration; old rows are protected.
 */
import {contentHash} from './identity.mjs';
import {hydrateCrm} from './hydrate-crm.mjs';
import {resolveImportedIdentities} from './crm-identity.mjs';
import {normalizePhoneKey} from '../../apps/api/src/database/constants.js';
import {verifyPassword} from '../../apps/api/src/auth.js';
import {createHash} from 'node:crypto';

export const productionOrigin='https://sklad-kontur.92.118.115.96.nip.io';
const normalizeEmail=value=>String(value??'').trim().toLowerCase();
const protectedCollections=['users','tenants','properties','units','leases','personal_accounts','account_statements','external_links','tickets','resource_readings','reading_submissions','billing_invoices','billing_payments'];

export function inspectProductionCollisions(state,dataset,{ownedUserIds=[],ownedTenantIds=[],plannedNativeIds=[]}={}){
  const users=new Set(ownedUserIds),tenants=new Set(ownedTenantIds),issues=[];
  for(const person of dataset.records.people.filter(row=>row.role!=='admin')){
    const phone=normalizePhoneKey(person.phone),email=normalizeEmail(person.email);
    for(const existing of state.users??[]){
      if(users.has(existing.id))continue;
      if(phone&&normalizePhoneKey(existing.phone)===phone)issues.push({kind:'phone',logicalId:person.id,existingId:existing.id});
      if(email&&normalizeEmail(existing.email)===email)issues.push({kind:'email',logicalId:person.id,existingId:existing.id});
    }
  }
  for(const party of dataset.records.tenants)for(const existing of state.tenants??[]){
    if(!tenants.has(existing.id)&&party.inn&&String(existing.inn??'')===party.inn)issues.push({kind:'inn',logicalId:party.id,existingId:existing.id});
  }
  const ids=new Set(plannedNativeIds.map(value=>value.toLowerCase()));
  for(const link of state.external_links??[])if(ids.has(String(link.externalId).toLowerCase()))issues.push({kind:'native_master_link',existingId:link.id,sourceId:link.sourceId,entityType:link.entityType,syncMode:link.syncMode??'master'});
  return {schemaVersion:1,namespace:dataset.namespace,datasetHash:contentHash(dataset),passed:issues.length===0,issues,automaticMerges:0,accessChanges:0,credentialsExposed:false};
}

export function protectedProductionRows(state){
  return Object.fromEntries(protectedCollections.map(table=>[table,Object.fromEntries((state[table]??[]).map(row=>[row.id,contentHash(row)]))]));
}

export function assertProtectedRows(state,protectedRows){
  for(const[table,rows]of Object.entries(protectedRows))for(const[id,hash]of Object.entries(rows)){
    const current=(state[table]??[]).find(row=>row.id===id);
    if(!current||contentHash(current)!==hash)throw Error('UNRELATED_PRODUCTION_ROW_CHANGED:'+table+'/'+id);
  }
}

/** Before original authorization is pinned: ordinary old/live API creates IDs.
 * Caller persists the private journal atomically before and after every POST.
 * No retry of uncertain creates/rotations; raw tokens stay only in that journal.
 */
export async function createInactiveProductionSourcesOverApi({dataset,sourcePlans,operatorId,authorization,collisionReport,journal,persistIntent,fetchImpl=fetch}){
  if(!authorization||typeof persistIntent!=='function'||!collisionReport?.passed||collisionReport.namespace!==dataset.namespace||collisionReport.datasetHash!==contentHash(dataset))throw Error('VERIFIED_PRODUCTION_COLLISION_REPORT_REQUIRED');
  if(sourcePlans.length!==2||new Set(sourcePlans.map(row=>row.sourceLogicalId)).size!==2)throw Error('EXACT_TWO_PRODUCTION_SOURCE_PLANS_REQUIRED');
  const definition=contentHash({namespace:dataset.namespace,sourcePlans,operatorId,collisionReportHash:contentHash(collisionReport)});
  if(journal.definitionHash&&journal.definitionHash!==definition)throw Error('PRODUCTION_SOURCE_INTENT_CHANGED');
  journal.definitionHash=definition;journal.namespace=dataset.namespace;journal.sources??=[];
  if(journal.sources.some(row=>!['created','complete'].includes(row.status)))throw Error('UNKNOWN_PRODUCTION_SOURCE_OUTCOME_REQUIRES_READ_ONLY_RECOVERY');
  async function call(route,method='GET',body){
    const response=await fetchImpl(productionOrigin+route,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+authorization,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();if(!response.ok)throw Object.assign(Error('ORDINARY_PRODUCTION_API_REJECTED'),{status:response.status,code:result.code??null});return result;
  }
  const me=await call('/api/auth/me');
  if(me.user?.id!==operatorId||me.user.role!=='admin')throw Error('ACTUAL_AUTHENTICATED_PRODUCTION_ADMIN_REQUIRED');
  const before=await call('/api/accounting');
  for(const source of sourcePlans){
    let entry=journal.sources.find(row=>row.sourceLogicalId===source.sourceLogicalId);
    if(entry){
      const existing=before.sources.find(row=>row.id===entry.sourceId);
      if(!existing||existing.environment!=='production'||existing.active||existing.name!==source.name)throw Error('EXACT_CREATED_INACTIVE_PRODUCTION_SOURCE_REQUIRED');
    }
    if(entry?.status==='complete'){
      const existing=before.sources.find(row=>row.id===entry.sourceId);
      if(!existing||existing.environment!=='production'||existing.active||!entry.token)throw Error('EXACT_CREATED_INACTIVE_PRODUCTION_SOURCE_REQUIRED');
      continue;
    }
    if(!entry){
      if(before.sources.some(row=>row.name===source.name))throw Error('PRODUCTION_SOURCE_NAME_COLLISION');
      entry={sourceLogicalId:source.sourceLogicalId,organizationNativeId:source.organizationId,baseIdentityHash:source.baseIdentityHash??null,name:source.name,status:'create_intent'};journal.sources.push(entry);await persistIntent(journal);
      try{
        const created=await call('/api/accounting/sources','POST',{name:source.name,environment:'production',active:false});
        if(!created.item?.id||created.item.environment!=='production'||created.item.active)throw Error('PRODUCTION_SOURCE_RESPONSE_MISMATCH');
        entry.sourceId=created.item.id;entry.status='created';await persistIntent(journal);
      }catch(error){entry.status='create_outcome_unknown';await persistIntent(journal);throw error;}
    }
    entry.status='token_intent';await persistIntent(journal);
    try{
      const rotated=await call('/api/accounting/sources/'+entry.sourceId+'/token','POST',{});
      if(typeof rotated.token!=='string'||rotated.token.length<32||rotated.source?.id!==entry.sourceId||rotated.source.active)throw Error('PRODUCTION_TOKEN_RESPONSE_MISMATCH');
      entry.token=rotated.token;entry.tokenHash=createHash('sha256').update(rotated.token).digest('hex');entry.status='complete';await persistIntent(journal);
    }catch(error){entry.status='token_outcome_unknown';await persistIntent(journal);throw error;}
  }
  const after=await call('/api/accounting');
  const createdIds=new Set(journal.sources.map(row=>row.sourceId));
  for(const old of before.sources.filter(row=>!createdIds.has(row.id))){if(contentHash(after.sources.find(row=>row.id===old.id))!==contentHash(old))throw Error('PREEXISTING_PRODUCTION_SOURCE_CHANGED');}
  return {namespace:dataset.namespace,operatorId,sources:journal.sources.map(({sourceLogicalId,sourceId,organizationNativeId})=>({sourceLogicalId,sourceId,organizationNativeId,environment:'production',active:false})),tokenFilesRequired:true,nativeCalls:0,activatedSources:0,existingSourcesPreserved:true};
}

async function productionOperator(db,{operatorId,sessionId}){
  const actor=db.getById('users',operatorId);
  const session=await db.authGetSession(sessionId);
  if(!actor||actor.role!=='admin'||actor.is_active!==1||!session||session.user_id!==actor.id||session.revoked_at||Date.parse(session.expires_at)<=Date.now()||!session.mfa_verified_at||await db.authIsDeviceBlocked(actor.id,session.device_hash))throw Error('LIVE_MFA_PRODUCTION_OPERATOR_SESSION_REQUIRED');
  return {...actor,authSessionId:sessionId};
}

/** Call inside the real database requestScope after ORIGINAL native import.
 * Sources/native identities and all non-fixture rows remain authoritative.
 */
export async function hydrateProductionCrm(db,dataset,index,bootstrap,inputs,policy){
  const actor=await productionOperator(db,policy);
  if(bootstrap.admin.id!==actor.id||bootstrap.namespace!==dataset.namespace||inputs.namespace!==dataset.namespace||!policy.protectedRows||!policy.collisionReport?.passed||policy.collisionReport.namespace!==dataset.namespace||policy.collisionReport.datasetHash!==contentHash(dataset))throw Error('EXACT_PRODUCTION_HYDRATION_BINDING_REQUIRED');
  for(const source of bootstrap.sources){const row=db.getById('accounting_sources',source.sourceId);if(!row||row.environment!=='production'||!row.active||source.baseIdentityHash!==index.baseIdentityHash)throw Error('ACTUAL_ORIGINAL_PRODUCTION_SOURCE_REQUIRED');}
  assertProtectedRows(db.data,policy.protectedRows);
  const resolved=resolveImportedIdentities(index,db.data,bootstrap.sources,{environment:'production'}).mapping;
  const ownedTenantIds=new Set(Object.entries(resolved).filter(([key])=>key.startsWith('tenants/')).map(([,id])=>id));
  for(const id of ownedTenantIds)if(policy.protectedRows.tenants?.[id])throw Error('PREEXISTING_CUSTOMER_CANNOT_BECOME_FIXTURE_OWNED');
  const result=await hydrateCrm(db,dataset,index,bootstrap,inputs,{environment:'production'});
  for(const credential of result.credentials.filter(row=>row.role==='tenant')){
    const person=dataset.records.people.find(row=>row.id===credential.logicalId),user=db.getById('users',credential.id);
    if(!person||!user||policy.protectedRows.users?.[user.id]||!inputs.passwords[person.id]||user.role!=='tenant')throw Error('ONLY_NEW_OWNED_FICTIONAL_PERSON_PASSWORD_ALLOWED');
    if(person.persona!=='owner'&&!ownedTenantIds.has(user.tenant_id))throw Error('EXACT_NATIVE_PARTY_PORTAL_USER_REQUIRED');
    if(!verifyPassword(inputs.passwords[person.id],user.password_hash)){
      db.updateUserPassword(user.id,inputs.passwords[person.id]);
      db.audit(actor,'rental_person_password_initialized','users',user.id,{namespace:dataset.namespace,logicalId:person.id,externalDelivery:false});
    }
    credential.password=inputs.passwords[person.id];credential.loginMethod='phone-and-password';
    credential.phone=user.phone;credential.actualExternalOtpDelivery=false;
  }
  assertProtectedRows(db.data,policy.protectedRows);
  return {...result,productionWrites:true,operatorId:actor.id,existingRowsPreserved:true,nativeFinancialBalancesSeeded:false,tenantPasswordEndpointAcceptanceRequired:true};
}
