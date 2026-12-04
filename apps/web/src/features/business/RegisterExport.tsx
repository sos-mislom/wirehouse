import { DismissibleMessage } from "../../ui";
import {useEffect,useRef,useState} from 'react';
import {apiRequest} from '../../api/client';
import {isRequestCancelled} from '../../api/read-errors';
import {deliverFile} from '../../platform/native';
import {sessionIdentity} from '../../platform/session-identity';
import {Button,Checkbox,IconButton} from '../../ui';
import {SidePanel} from '../../ui/SidePanel';
import {ActionIcon} from './ActionIcon';
import type {ReportExportFile,ReportExportKind} from '../../../../../packages/contracts/src/report-exports';

export type RegisterExportOptions={token:string;kind:ReportExportKind;filters?:Record<string,string>;reportId?:string;allRows?:boolean;customFields?:boolean};
export function RegisterExport({title,options,ids,columns,query,disabled}:{title:string;options:RegisterExportOptions;ids:string[];columns:string[];query:string;disabled?:boolean}){
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[includeCustomFields,setIncludeCustomFields]=useState(false);
 const generation=useRef(0),controller=useRef<AbortController|null>(null),scope=sessionIdentity(options.token)+'/'+options.kind+'/'+(options.reportId??''),owner=useRef(scope);owner.current=scope;
 useEffect(()=>{setOpen(false);setBusy('');setError('');return()=>{generation.current++;controller.current?.abort();};},[scope]);
 const close=()=>{generation.current++;controller.current?.abort();setBusy('');setOpen(false);};
 const download=async(format:'xlsx'|'csv')=>{
  if(busy)return;const started=++generation.current;controller.current?.abort();const abort=new AbortController();controller.current=abort;setBusy(format);setError('');
  try{
   const file=await apiRequest<ReportExportFile>(`/api/reports/${options.kind}/export`,{token:options.token,method:'POST',signal:abort.signal,body:{format,ids:options.allRows?null:ids,columns,query,filters:options.filters??{},...(options.reportId?{reportId:options.reportId}:{}),includeCustomFields}});
   if(started!==generation.current||owner.current!==scope)return;
   const raw=atob(file.contentBase64),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
   await deliverFile(new Blob([bytes],{type:file.mimeType}),file.fileName);
   if(started===generation.current&&owner.current===scope)setOpen(false);
  }catch(e){if(started===generation.current&&owner.current===scope&&!isRequestCancelled(e,abort.signal))setError(e instanceof Error?e.message:'Не удалось скачать отчёт');}
  finally{if(started===generation.current&&owner.current===scope)setBusy('');}
 };
 return <><IconButton label={`Экспорт: ${title}`} disabled={disabled||!columns.length} onClick={()=>{setError('');setIncludeCustomFields(false);setOpen(true);}}><ActionIcon name='download'/></IconButton>{open&&<SidePanel title={`Экспорт · ${title}`} onClose={close}><div className='business-stack'>{options.customFields&&<Checkbox checked={includeCustomFields} disabled={Boolean(busy)} onChange={e=>setIncludeCustomFields(e.target.checked)}>Включить дополнительные поля</Checkbox>}<Button variant='primary' busy={busy==='xlsx'} disabled={Boolean(busy)} onClick={()=>void download('xlsx')}>Excel (.xlsx)</Button><Button busy={busy==='csv'} disabled={Boolean(busy)} onClick={()=>void download('csv')}>CSV (.csv)</Button>{error&&<DismissibleMessage message={error} className="notice notice--error" role="alert" />}</div></SidePanel>}</>;
}
