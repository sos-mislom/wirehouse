import {hasPermission} from '../../../../packages/contracts/src/permissions.ts';
import {accessReportAssignments} from './access-report.js';
import {readingsWorkspace} from './readings.js';
import {ticketOversightReport} from './ticket-oversight.js';
import {businessError} from './accounting.js';
import {buildReportFile} from '../services/report-file.js';

const roleNames={owner:'Собственник',tenant:'Арендатор',manager:'Менеджер',worker:'Исполнитель'};
const stateNames={active:'Действует',future:'Ещё не начался',history:'Только история',expired:'Истёк',revoked:'Отозван'};
const readingNames={pending:'На проверке',accepted:'Принято',rejected:'Отклонено'};
const deliveryNames={not_required:'Не требуется',not_accepted:'Не принято инженером',pending:'Ожидает передачи',failed:'Ошибка передачи',unconfirmed:'Нет подтверждения проводки',transferred:'Передано в 1С'};
const date=value=>value?new Date(value):'';
const cell=(group,key,label)=>({group,key,label});
const single=(key,label)=>cell(key,key,label);
const month=value=>value?new Date(value.slice(0,7)+'-01T00:00:00Z').toLocaleDateString('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'}):'';
const reasonNames={missing_in_site:'Нет на сайте',missing_in_native:'Нет в 1С',version_behind:'Версия сайта отстаёт',version_ahead:'Версия сайта опережает снимок',snapshot_missing:'Нет исходного снимка',snapshot_mismatch:'Поля не совпадают',canonical_missing:'Связанная запись не найдена',canonical_tenant_missing:'Контрагент не найден',contact_phone_missing:'Нет контактного телефона',duplicate_tenant_phone:'Телефон у нескольких контрагентов',duplicate_user_phone:'Телефон у нескольких пользователей',phone_user_owner_mismatch:'Пользователь связан с другим контрагентом',unit_multiple_active_tenants:'У помещения несколько арендаторов',user_unit_owner_mismatch:'Доступ к помещению другого арендатора'};
const requirePermission=(actor,permission)=>{if(!hasPermission(actor,permission))throw businessError('Нет доступа к этому отчёту',403,'REPORT_FORBIDDEN');};

export function reportDataset(db,actor,kind,input){
 requirePermission(actor,'workspace.read');
 const filters=input.filters??{};
 if(kind==='access'){
  const rows=accessReportAssignments(db,actor).map(a=>({id:a.id,user:a.report.userName,phone:a.report.phone??'',party:a.report.tenantName??'',scope:a.report.unitLabel,role:roleNames[a.businessRole]??'Участник',from:a.validFrom,to:a.report.effectiveValidTo??'Бессрочно',state:stateNames[a.report.state],reason:a.reason}));
  return{title:'Доступы пользователей',rows,columns:[single('user','Пользователь'),single('phone','Телефон'),single('party','Контрагент'),single('scope','Помещение / область'),single('role','Бизнес-роль'),cell('period','from','Доступ с'),cell('period','to','Доступ до'),cell('period','state','Состояние')]};
 }
 if(kind==='readings'){
  const data=readingsWorkspace(db,actor),workerId=actor.role==='worker'?actor.id:filters.workerId;
  const assigned=new Set(data.meters.filter(m=>m.active&&(!workerId||m.responsibleId===workerId)).map(m=>m.id));
  if(filters.delivery && filters.delivery!=='not_transferred' && !Object.hasOwn(deliveryNames,filters.delivery))throw businessError('Неизвестное состояние передачи показаний',400,'REPORT_FILTER_INVALID');
  const rows=data.submissions.filter(s=>(!workerId||assigned.has(s.meterId))).map(s=>{
   const meter=data.meters.find(m=>m.id===s.meterId),period=data.periods.find(p=>p.id===s.periodId);
   return {
    id:s.id,meter:meter?.name??'Прибор',period:month(period?.startsOn),periodName:period?.name??'',
    previous:s.previous,value:s.value,consumption:s.consumption,
    status:readingNames[s.status]??'Неизвестно',statusKey:s.status,
    delivery:deliveryNames[s.accountingStatus]??'Ожидает передачи',deliveryKey:s.accountingStatus,
    transferredAt:date(s.accountingTransferredAt),
    deliveryError:s.accountingError?`${s.accountingError.code}: ${s.accountingError.message}`:'',
    date:date(s.createdAt),anomaly:s.anomaly?'Отклонение расхода':'',
   };
  });
  const matchesDelivery = row => !filters.delivery || (filters.delivery==='not_transferred'
   ? row.statusKey==='accepted'&&['pending','failed','unconfirmed'].includes(row.deliveryKey)
   : row.deliveryKey===filters.delivery);
  return {
   title:'Показания',
   rows:rows.filter(row=>(!filters.status||row.statusKey===filters.status)&&matchesDelivery(row)),
   authorizedRows:rows,
   columns:[cell('meter','meter','Прибор'),cell('meter','period','Период'),cell('value','previous','Предыдущее показание'),cell('value','value','Новое показание'),cell('value','consumption','Расход'),cell('status','status','Проверка'),cell('status','anomaly','Отклонение'),cell('delivery','delivery','Передача в 1С'),cell('delivery','transferredAt','Подтверждено 1С'),cell('delivery','deliveryError','Ошибка 1С'),single('date','Отправлено')],
  };
 }
 if(kind==='integration'||kind==='integration-issues'){
  requirePermission(actor,'exchange.manage');
  const reports=db.data.integration_reports;
  if(kind==='integration'){
   const all=reports.map(r=>({id:r.id,sourceId:r.sourceId,source:db.getById('accounting_sources',r.sourceId)?.name??'Источник',kind:r.kind==='bootstrap'?'Проверка сопоставлений':'Сверка с 1С',date:date(r.createdAt),result:r.status==='ok'?'Совпадает':`${Number(r.report.issueCount??r.report.issues?.length??0)} расхождений`}));
   return{title:'Отчёты сверки',rows:all.filter(r=>!filters.sourceId||r.sourceId===filters.sourceId),authorizedRows:all,columns:[single('source','Источник'),single('kind','Проверка'),single('date','Время'),single('result','Результат')]};
  }
  const report=reports.find(r=>r.id===input.reportId);if(!report)throw businessError('Отчёт недоступен',403,'REPORT_FORBIDDEN');
  const rows=(report.report.issues??[]).map((r,i)=>({id:String(i),reason:reasonNames[r.reason]??'Требуется проверка сопоставления',record:[r.kind,r.phone,r.externalId??r.externalIds?.join(' · ')??r.unitId??r.tenantId??r.tenantIds?.join(' · ')??r.userId].filter(Boolean).join(' · '),values:r.fields?.join(', ')??(r.nativeVersion!==undefined?`1С: ${r.nativeVersion} · сайт: ${r.siteVersion??'—'}`:'—')}));
  return{title:'Результат проверки обмена',rows,columns:[single('reason','Что проверить'),single('record','Запись'),single('values','Различия')]};
 }
 if(kind.startsWith('ticket-')){
  const params=new URLSearchParams(filters),all=ticketOversightReport(db,actor,new URLSearchParams({includeMaintenance:'true',repeatBy:filters.repeatBy??'unit'})),report=ticketOversightReport(db,actor,params);
  if(kind==='ticket-summary'){
   const by=filters.groupBy??'team';if(!['property','type','status','source','team','assignee'].includes(by))throw businessError('Выберите группировку',400);
   return{title:'Нагрузка и обращения',rows:report.groups[by].map(r=>({...r,group:r.label})),authorizedRows:all.groups[by],columns:[single('group','Группа'),single('total','Всего'),single('new','Новые'),single('inProgress','В работе'),single('completed','Выполнено'),single('overdue','Просрочено')]};
  }
  if(kind==='ticket-repeats')return{title:'Повторные обращения',rows:report.repeats.map(r=>({...r,id:r.key,group:r.label,tickets:r.ticketIds.map(id=>report.items.find(t=>t.id===id)?.number??'Заявка').join(', ')})),authorizedRows:all.repeats.map(r=>({...r,id:r.key})),columns:[single('group','Группа'),single('count','Обращений'),single('tickets','Заявки')]};
  if(kind!=='ticket-deadlines')throw businessError('Отчёт не найден',404);
  const clock=c=>c?.overdue?`${Math.ceil(c.overdueMinutes/60)} ч`:(c?.finishedAt??c?.dueAt)?date(c.finishedAt??c.dueAt):'';
  const rows=report.items.map(r=>({...r,searchText:[r.number,r.title,r.unitNumber,r.ticketTypeTitle,...Object.values(r.customFields).map(String)].join(' '),type:r.ticketTypeTitle,property:r.propertyName,unit:r.unitNumber,assignee:r.assignedToName??'Не назначен',reaction:r.sla.tracking?clock(r.sla.reaction):'Не отслеживалась',completion:clock(r.sla.completion)}));
  const columns=[cell('number','number','Номер'),cell('number','title','Тема'),single('type','Тип'),cell('unit','property','Объект'),cell('unit','unit','Помещение'),single('assignee','Исполнитель'),single('reaction','Реакция'),single('completion','Выполнение')];
  if(input.includeCustomFields){const defs=new Map();for(const r of report.items)for(const d of r.fieldDefinitions)defs.set(`${d.key}:${d.type}:${d.title}`,d);let index=0;for(const d of defs.values()){const key='custom_'+index++;columns.push(cell('extra',key,d.title));for(const row of rows)row[key]=row.fieldDefinitions.some(f=>f.key===d.key&&f.type===d.type&&f.title===d.title)?row.customFields[d.key]??'':'';}}
  return{title:'Контроль заявок',rows,authorizedRows:all.items,columns};
 }
 throw businessError('Отчёт не найден',404);
}

export async function exportReport(db,actor,kind,input){
 const data=reportDataset(db,actor,kind,input),allowed=data.authorizedRows??data.rows,allowedIds=new Set(allowed.map(r=>r.id));
 if(input.ids===null&&kind!=='integration-issues')throw businessError('Укажите строки отчёта',400);
 if(input.ids?.some(id=>!allowedIds.has(id)))throw businessError('Данные отчёта изменились или недоступны. Обновите реестр.',403,'REPORT_FORBIDDEN');
 const requested=input.ids===null?null:new Set(input.ids),query=(input.query??'').trim().toLocaleLowerCase('ru');
 const rows=data.rows.filter(r=>(!requested||requested.has(r.id))&&(!query||Object.values(r).some(v=>typeof v==='string'&&v.toLocaleLowerCase('ru').includes(query))));
 const groups=new Set(data.columns.map(c=>c.group));if(input.columns.some(key=>!groups.has(key)))throw businessError('Неизвестные столбцы отчёта',400,'REPORT_COLUMNS_INVALID');
 const columns=input.columns.flatMap(group=>data.columns.filter(c=>c.group===group));
 if(input.includeCustomFields){if(kind!=='ticket-deadlines')throw businessError('Дополнительные поля недоступны в этом отчёте',400);columns.push(...data.columns.filter(c=>c.group==='extra'));}
 return buildReportFile({title:data.title,columns,rows,format:input.format});
}
