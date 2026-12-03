import {requireContext} from './context-access.js';
import {requiredRecord,businessError} from './accounting.js';
import {canReadDocument} from './documents.js';

const deny=()=>{throw businessError('Действие больше недоступно. Обновите данные.',403,'CONTEXT_PERMISSION_DENIED');};
const operations={equipment:['equipment','equipment.write'],meters:['meters','meters.write'],plans:['maintenance_plans','maintenance.write'],expenses:['operating_expenses','expenses.write'],services:['service_catalog','services.write']};
function operationContext(db,actor,record,permission){
 if(!record?.propertyId)deny();
 requireContext(db,actor,permission,record.unitId?'units':'properties',record.unitId??record.propertyId);
}
/** A durable receipt never substitutes for today's role and entity permissions. */
export function authorizeFieldCommandReplay(db,actor,command,body,receipt){
 const item=receipt.item;
 if(command.kind==='ticket-update'||command.kind==='ticket-terms'){
  const ticket=requiredRecord(db,'tickets',command.id);
  requireContext(db,actor,'workspace.read','tickets',ticket.id);
  if(actor.role==='worker'&&ticket.assigned_to!==actor.id)deny();
  if(command.kind==='ticket-terms'){
   requireContext(db,actor,'services.write','tickets',ticket.id);
   requireContext(db,actor,'finance.read','tickets',ticket.id);
  }else{
   requireContext(db,actor,'tickets.write','tickets',ticket.id);
   if(actor.role==='worker'&&(Object.keys(body).some(key=>!['status','reason','reopenReason','updatedAt'].includes(key))||!['in_progress','completed'].includes(body.status)))deny();
   if(actor.role==='tenant'&&(body.status!=='rejected'||Object.keys(body).some(key=>!['status','reason','reopenReason','updatedAt'].includes(key))))deny();
   if(body.unitId)requireContext(db,actor,'tickets.write','units',body.unitId);
  }
  if(item?.financialAccess||receipt.ticket?.financialAccess)requireContext(db,actor,'finance.read','tickets',ticket.id);
 }
 if(command.kind==='maintenance-change'){
  const ticket=requiredRecord(db,'tickets',command.id);
  if(!ticket.maintenance_plan_id||item?.id!==ticket.id||actor.role==='tenant'||(actor.role==='worker'&&ticket.assigned_to!==actor.id))deny();
  requireContext(db,actor,body.toDate?'maintenance.write':'tickets.write','tickets',ticket.id);
 }
 if(command.kind==='reading-review'||command.kind==='reading-photo'){
  const submission=requiredRecord(db,'reading_submissions',command.id);
  requireContext(db,actor,'readings.review','meters',submission.meterId);
  if(item?.id!==submission.id)deny();
  if(command.kind==='reading-photo'&&!['admin','manager'].includes(actor.role))deny();
  if(command.kind==='reading-photo'&&body.photo)requireContext(db,actor,'readings.submit','meters',submission.meterId);
  if(item?.photoDocumentId&&!canReadDocument(db,actor,item.photoDocumentId))deny();
 }
 if(command.kind==='reading-period'){
  requireContext(db,actor,'meters.write','properties',body.propertyId);
  const period=requiredRecord(db,'reading_periods',item?.id);
  if(period.propertyId!==body.propertyId||item.propertyId!==body.propertyId)deny();
 }
 if(command.kind==='operation-create'||command.kind==='operation-update'){
  if(!['admin','manager'].includes(actor.role))deny();
  const [table,permission]=operations[command.operation]??[];if(!table)deny();
  const record=requiredRecord(db,table,command.id??item?.id);
  if(record.id!==item?.id)deny();
  operationContext(db,actor,record,permission);operationContext(db,actor,item,permission);
  if(body.propertyId)requireContext(db,actor,permission,body.unitId?'units':'properties',body.unitId??body.propertyId);
  if(command.operation==='meters'&&record.responsibleId&&actor.role==='worker'&&record.responsibleId!==actor.id)deny();
 }
 if(command.kind==='document-version'){
  const original=requiredRecord(db,'entity_documents',command.id),links=db.data.document_links.filter(link=>link.documentId===original.id);
  if(original.source==='one_c'||!links.length||!canReadDocument(db,actor,item?.id))deny();
  for(const link of links)requireContext(db,actor,'documents.write',link.entityType,link.entityId);
 }
}
