import { DismissibleMessage } from "../../ui";
import {useState} from 'react';
import type {AuditEvent} from '../../../../../packages/contracts/src/registry';
import {IconButton} from '../../ui';
import {ActionIcon} from '../business/ActionIcon';
import {deliverFile} from '../../platform/native';
import {auditPresentation,auditDisplayValue,auditActionLabel,auditEntityLabel} from './audit-presentation';

export function AuditEventDetails({event,onClose}:{event:AuditEvent;onClose?:()=>void}){
 const {items,paired,download}=auditPresentation(event),[error,setError]=useState('');
 async function save(){setError('');try{await deliverFile(new Blob([JSON.stringify(download,null,2)],{type:'application/json;charset=utf-8'}),'Изменения-'+event.createdAt.slice(0,10)+'.json');}catch{setError('Не удалось скачать файл. Попробуйте ещё раз.');}}
 return<section id={'audit-detail-'+event.id} aria-label='Подробности изменения'>
  <div className='audit-detail-heading'><strong>{auditActionLabel(event.action)} · {auditEntityLabel(event.entityType)}</strong><div className='mvp-actions'><IconButton label='Скачать подробности' onClick={()=>void save()}><ActionIcon name='download'/></IconButton>{onClose&&<IconButton label='Закрыть подробности' onClick={onClose}><ActionIcon name='close'/></IconButton>}</div></div>
  <p>{event.actorName||'Система'} · {new Date(event.createdAt).toLocaleString('ru-RU')}</p>
  {items.length?<dl className='audit-changes'>{items.map(item=><div className='audit-change' key={item.key}><dt>{item.label}</dt>{paired&&<dd><small>Было</small>{auditDisplayValue(item.before,item.key)}</dd>}<dd><small>{paired?'Стало':'Значение'}</small>{auditDisplayValue(item.after,item.key)}</dd></div>)}</dl>:<p>Событие сохранено в истории.</p>}
  {error&&<DismissibleMessage message={error} className="notice notice--error" role="alert" />}
 </section>;
}
