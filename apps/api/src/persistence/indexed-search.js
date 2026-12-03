import {hasPermission} from '../../../../packages/contracts/src/permissions.ts';

import {grants, validGrant, liveActor, visibleTicket} from './read-access-sql.js';

const texts={
 tickets:`COALESCE(t.number,'')||' '||COALESCE(t.title,'')||' '||COALESCE(t.description,'')||' '||COALESCE(t.category,'')`,
 tenants:`COALESCE(c.name,'')||' '||COALESCE(c.inn,'')||' '||COALESCE(c.contact_name,'')||' '||COALESCE(c.phone,'')||' '||COALESCE(c.email,'')`,
 properties:`COALESCE(p.name,'')||' '||COALESCE(p.address,'')||' '||COALESCE(p.description,'')`,
 units:`COALESCE(u.number,'')||' '||COALESCE(u.building,'')||' '||COALESCE(u.entrance,'')`,
 users:`COALESCE(a.full_name,'')`,
 tenantNames:`COALESCE(c.name,'')`,
};
const match=(kind,short)=>short?`to_tsvector('simple'::regconfig,warehouse.search_key(${texts[kind]})) @@ to_tsquery('simple'::regconfig,$5)`:`warehouse.search_hex(${texts[kind]}) LIKE '%'||warehouse.search_hex($5)||'%' AND strpos(warehouse.search_key(${texts[kind]}),$5)>0`;
export function indexedSearchStatement(kind,{short=false}={}){
  if(kind==='tickets')return `${grants},
    unit_matches AS MATERIALIZED(SELECT u.id FROM warehouse.units u WHERE ${match('units',short)}),
    property_matches AS MATERIALIZED(SELECT p.id FROM warehouse.properties p WHERE ${match('properties',short)}),
    user_matches AS MATERIALIZED(SELECT a.id FROM warehouse.users a WHERE ${match('users',short)}),
    tenant_matches AS MATERIALIZED(SELECT c.id FROM warehouse.tenants c WHERE ${match('tenantNames',short)}),
    candidates AS (
    SELECT t.id FROM warehouse.tickets t WHERE ${match('tickets',short)}
    UNION SELECT t.id FROM unit_matches u JOIN LATERAL(SELECT id FROM warehouse.tickets WHERE unit_id=u.id OFFSET 0)t ON true
    UNION SELECT t.id FROM property_matches p JOIN LATERAL(SELECT id FROM warehouse.tickets WHERE property_id=p.id OFFSET 0)t ON true
    UNION SELECT t.id FROM user_matches a JOIN LATERAL(SELECT id FROM warehouse.tickets WHERE created_by=a.id OR assigned_to=a.id OFFSET 0)t ON true
    UNION SELECT t.id FROM tenant_matches c JOIN LATERAL(SELECT id FROM warehouse.tickets WHERE tenant_id=c.id OFFSET 0)t ON true
  ) SELECT t.id FROM candidates c JOIN LATERAL(SELECT t_lookup.* FROM warehouse.tickets t_lookup WHERE t_lookup.id=c.id OFFSET 0)t ON true LEFT JOIN warehouse.ticket_workflows w ON w.ticket_id=t.id
  WHERE ${visibleTicket} LIMIT 5001`;
  if(kind==='properties')return `${grants} SELECT p.id FROM warehouse.properties p WHERE ${match('properties',short)} AND ${liveActor} AND ($2='admin' OR EXISTS(SELECT 1 FROM grants g WHERE g.property_id=p.id AND ${validGrant()})) LIMIT 5001`;
  if(kind==='tenants')return `${grants},
    unit_matches AS MATERIALIZED(SELECT u.id FROM warehouse.units u WHERE ${match('units',short)}),
    property_matches AS MATERIALIZED(SELECT p.id FROM warehouse.properties p WHERE ${match('properties',short)}),
    candidates AS (
    SELECT c.id FROM warehouse.tenants c WHERE ${match('tenants',short)}
    UNION SELECT l.tenant_id FROM unit_matches u JOIN warehouse.leases l ON l.unit_id=u.id
    UNION SELECT l.tenant_id FROM property_matches p JOIN warehouse.units u ON u.property_id=p.id JOIN warehouse.leases l ON l.unit_id=u.id
  ) SELECT c.id FROM candidates matched JOIN LATERAL(SELECT c_lookup.* FROM warehouse.tenants c_lookup WHERE c_lookup.id=matched.id OFFSET 0)c ON true WHERE ${liveActor} AND ($2='admin' OR EXISTS(
    SELECT 1 FROM warehouse.leases l JOIN warehouse.units u ON u.id=l.unit_id JOIN grants g ON
    ((g.scope_type='property' AND g.scope_id=u.property_id) OR(g.scope_type='unit' AND g.scope_id=u.id) OR(g.scope_type='lease' AND g.scope_id=l.id))
    WHERE l.tenant_id=c.id AND ${validGrant()} AND NOT(g.business_role IN('owner','tenant') AND g.scope_type IN('property','unit'))
  )) LIMIT 5001`;
  throw new Error('Unknown search kind');
}
export function createIndexedSearchRepository({readClient}){return {
  async indexedSearch(actor,{kind,q}){
    const permission=kind==='tenants'?'finance.read':'workspace.read';
    if(!hasPermission(actor,permission))throw Object.assign(new Error('Нет доступа к этому поиску'),{status:403,code:'SEARCH_FORBIDDEN'});
    if(!q)return {ids:null,truncated:false,totalAtLeast:0};
    const normalized=q.toLocaleLowerCase('ru').replaceAll('ё','е'),short=normalized.length<3,tokens=normalized.match(/[\p{L}\p{N}]+/gu)??[];
    if(short&&!tokens.length)return {ids:[],truncated:false,totalAtLeast:0};
    const query=short?tokens.map((t)=>`${t}:*`).join('&'):normalized,client=readClient();
    await client.query(`SET LOCAL statement_timeout='2s'`);
    try{const {rows}=await client.query(indexedSearchStatement(kind,{short}),[actor.id,actor.role,new Date().toISOString().slice(0,10),permission,query]);return {ids:rows.slice(0,5000).map((r)=>r.id),truncated:rows.length>5000,totalAtLeast:rows.length};}
    catch(e){if(e.code==='57014')throw Object.assign(new Error('Поиск слишком широкий. Уточните запрос.'),{status:400,code:'SEARCH_TOO_BROAD'});throw e;}
  },
};}
