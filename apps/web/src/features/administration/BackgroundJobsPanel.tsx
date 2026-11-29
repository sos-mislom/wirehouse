import {useState} from 'react';
import type {BackgroundJob,BackgroundJobName,BackgroundJobRun} from '../../../../../packages/contracts/src/background-jobs';
import {IconButton} from '../../ui';
import {SidePanel} from '../../ui/SidePanel';
import {ActionIcon,Feedback,Register,useResource} from '../business/shared';
import {formatDateTime} from '../../shared/format';
import './background-jobs.css';

const labels:Record<BackgroundJobName,string>={maintenance:'ППР и обслуживание',notification_delivery:'Доставка уведомлений',observability:'Контроль состояния'};
const date=(value:string|null)=>value?formatDateTime(value,'ru'):'—';
const status=(job:BackgroundJob)=>job.status==='running'?(job.inflight?'Выполняется':'Требует проверки'):job.status==='succeeded'?'Выполнено':job.status==='failed'?'Ошибка':'Ещё не запускалось';
const runStatus=(run:BackgroundJobRun)=>run.status==='succeeded'?'Выполнено':run.status==='failed'?'Ошибка':run.status==='lease_expired'?'Не подтверждено завершение':'Выполняется';
function BackgroundJobDetail({token,name,onClose}:{token:string;name:BackgroundJobName;onClose:()=>void}){
  const resource=useResource<{items:BackgroundJob[];history:BackgroundJobRun[]}>(token,`/api/background-jobs?name=${name}`,{items:[],history:[]}),job=resource.data.items.find((j)=>j.name===name);
  return <SidePanel title={labels[name]} onClose={onClose}>
    <Feedback error={resource.error} loading={resource.loading}/>
    {job&&<dl className='background-job-details'><div><dt>Состояние</dt><dd>{status(job)}</dd></div><div><dt>Последний запуск</dt><dd>{date(job.lastStartedAt)}</dd></div><div><dt>Успешное завершение</dt><dd>{date(job.lastSuccessAt)}</dd></div><div><dt>Последний сбой</dt><dd>{date(job.lastFailureAt)}</dd></div><div><dt>Ошибок подряд</dt><dd>{job.consecutiveFailures}</dd></div><div><dt>Пропущено повторных запусков</dt><dd>{job.skippedCount}</dd></div></dl>}
    <Register title='История запусков' rows={resource.data.history} searchText={(r)=>`${date(r.startedAt)} ${runStatus(r)}`} columns={[{key:'started',label:'Начало',render:(r)=>date(r.startedAt)},{key:'finished',label:'Завершение',render:(r)=>date(r.finishedAt)},{key:'status',label:'Состояние',render:runStatus}]} empty='Запусков пока нет.'/>
  </SidePanel>;
}
export function BackgroundJobsPanel({token}:{token:string}){
  const resource=useResource<{items:BackgroundJob[];history:BackgroundJobRun[]}>(token,'/api/background-jobs',{items:[],history:[]});
  const [selected,setSelected]=useState<BackgroundJobName>();
  return <section className='background-jobs'><Feedback error={resource.error} loading={resource.loading}/><Register title='Фоновые задания' searchable={false} rows={resource.data.items.map((j)=>({...j,id:j.name}))} searchText={(j)=>labels[j.name]} action={<IconButton label='Обновить состояние заданий' disabled={resource.refreshing} onClick={()=>void resource.load().catch(()=>{})}><ActionIcon name='refresh'/></IconButton>} onSelect={(j)=>setSelected(j.name)} columns={[{key:'name',label:'Задание',render:(j)=><strong>{labels[j.name]}</strong>},{key:'status',label:'Состояние',render:status},{key:'success',label:'Последнее успешное',render:(j)=>date(j.lastSuccessAt)},{key:'failure',label:'Последний сбой',render:(j)=>date(j.lastFailureAt),optional:true}]} empty='Фоновые задания ещё не запускались.'/>{selected&&<BackgroundJobDetail key={selected} token={token} name={selected} onClose={()=>setSelected(undefined)}/>}</section>;
}
