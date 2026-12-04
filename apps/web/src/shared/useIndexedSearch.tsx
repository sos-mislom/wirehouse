import { DismissibleMessage } from "../ui";
import {useCallback,useMemo,useRef} from 'react';
import {useLiveQuery} from '../realtime/RealtimeContext';
import type {IndexedSearchKind,IndexedSearchResult} from '../../../../packages/contracts/src/indexed-search';

const empty:IndexedSearchResult={ids:null,truncated:false,totalAtLeast:0};
export function useIndexedSearch(token:string|undefined,kind:IndexedSearchKind,query:string){
  const q=query.trim().slice(0,300),resource=useLiveQuery<IndexedSearchResult>(token,`/api/search?kind=${kind}&q=${encodeURIComponent(q)}`,empty,{enabled:Boolean(q),delay:250});
  const last=useRef<{token:string|undefined;ids:Set<string>|null}>({token,ids:null});
  if(last.current.token!==token||!q)last.current={token,ids:null};
  const received=useMemo(()=>resource.data.ids?new Set(resource.data.ids):null,[resource.data.ids]);
  if(resource.hasData&&!resource.error)last.current.ids=received;
  const ids=resource.error?null:last.current.ids;
  const offline=Boolean(resource.error&&resource.errorStatus===0);
  const matches=useCallback((id:string,offlineText='')=>{
    if(!q)return true;
    if(resource.error)return offline&&offlineText.toLocaleLowerCase('ru').replaceAll('ё','е').includes(q.toLocaleLowerCase('ru').replaceAll('ё','е'));
    return ids===null||ids.has(id);
  },[q,ids,resource.error,offline]);
  return {matches,loading:Boolean(q&&resource.loading),error:q?resource.error:'',truncated:Boolean(q&&!resource.error&&resource.data.truncated),totalAtLeast:resource.data.totalAtLeast};
}
export function IndexedSearchNotice({search}:{search:ReturnType<typeof useIndexedSearch>}){
  return search.error?<DismissibleMessage message={search.error} className="notice notice--error" role="alert" />:search.truncated?<p className='field-hint' role='status'>Найдено больше 5 000 записей. Уточните поиск.</p>:null;
}
