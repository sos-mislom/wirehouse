import {hasPermission} from '../../../../packages/contracts/src/permissions.ts';
import {contextCan,entityContext,isTerminatedTenantGrant} from './context-access.js';

const scopes={property:'properties',unit:'units',lease:'leases',account:'personal_accounts'};
export function projectAccessAssignment(db,actor,assignment){
 const admin=hasPermission(actor,'permissions.manage'),user=db.getById('users',assignment.userId);
 const type=scopes[assignment.scopeType],ctx=type&&entityContext(db,type,assignment.scopeId);
 const visible=admin||Boolean(type&&contextCan(db,actor,'workspace.read',type,assignment.scopeId));
 const finance=admin||Boolean(type&&contextCan(db,actor,'finance.read',type,assignment.scopeId));
 const property=visible&&ctx&&db.getById('properties',ctx.propertyId),unit=visible&&ctx?.unitId&&db.getById('units',ctx.unitId);
 const lease=ctx?.leaseIds[0]&&db.getById('leases',ctx.leaseIds[0]);
 let effectiveValidTo=assignment.validTo;
 if(assignment.businessRole==='tenant'&&lease&&(!effectiveValidTo||lease.end_date<effectiveValidTo))effectiveValidTo=lease.end_date;
 const tenantId=user?.tenant_id??lease?.tenant_id;
 const tenant=finance&&tenantId&&db.getById('tenants',tenantId);
 const today=new Date().toISOString().slice(0,10);
 const state=assignment.revokedAt?'revoked':isTerminatedTenantGrant(assignment,lease)?'expired':assignment.validFrom>today?'future':effectiveValidTo&&effectiveValidTo<today?(assignment.retainHistory?'history':'expired'):'active';
 return{userName:user?.full_name??'Учётная запись',phone:admin||user?.id===actor.id?user?.phone??null:null,tenantName:tenant?.name??null,propertyName:property?.name??null,unitLabel:unit?`${property?.name??'Объект'} · ${unit.number}`:property?`${property.name} · Все помещения`:'Область недоступна',effectiveValidTo,state};
}
export function accessReportAssignments(db,actor){
 return db.data.user_assignments.filter(a=>hasPermission(actor,'permissions.manage')||a.userId===actor.id).map(a=>({...a,report:projectAccessAssignment(db,actor,a)}));
}
