import {useState} from 'react';
import {IconButton} from '../../ui';
import {SidePanel} from '../../ui/SidePanel';
import {ActionIcon,Register} from '../business/shared';
import {FilterSearch} from '../business/FilterBar';
import {useIndexedSearch,IndexedSearchNotice} from '../../shared/useIndexedSearch';

export function PropertySearch({token,properties,onSelect}:{token:string;properties:{id:string;name:string;address:string}[];onSelect:(id:string)=>void}){
  const [open,setOpen]=useState(false),[query,setQuery]=useState('');
  const search=useIndexedSearch(token,'properties',open?query:'');
  return <><IconButton label='Найти объект' onClick={()=>setOpen(true)}><ActionIcon name='search'/></IconButton>{open&&<SidePanel title='Найти объект' onClose={()=>setOpen(false)}><FilterSearch label='Поиск объектов' placeholder='Название или адрес' value={query} maxLength={300} onChange={setQuery}/><IndexedSearchNotice search={search}/><div aria-busy={search.loading}><Register title='Результаты' searchable={false} rows={properties.filter((p)=>search.matches(p.id,`${p.name} ${p.address}`))} searchText={()=>''} columns={[{key:'name',label:'Объект',render:(p)=><strong>{p.name}</strong>},{key:'address',label:'Адрес',render:(p)=>p.address}]} onSelect={(p)=>{setOpen(false);onSelect(p.id);}}/></div></SidePanel>}</>;
}
