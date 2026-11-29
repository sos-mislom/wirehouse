import {hasPermission} from '../../../../packages/contracts/src/permissions.ts';

// Resolve exactly the current assignment scopes. A retained expired assignment
// may read historical records; it never turns into a property-wide grant.
const grants=`WITH grants AS (
 SELECT a.*,COALESCE(p.id,u.property_id,lu.property_id) property_id,
 COALESCE(u.id,l.unit_id) unit_id,l.id lease_id,
 CASE WHEN a.business_role='tenant' THEN LEAST(a.valid_to,COALESCE(l.end_date,first_lease.end_date)) ELSE a.valid_to END effective_valid_to
 FROM warehouse.user_assignments a
 LEFT JOIN warehouse.properties p ON a.scope_type='property' AND p.id=a.scope_id
 LEFT JOIN warehouse.units u ON a.scope_type='unit' AND u.id=a.scope_id
 LEFT JOIN warehouse.personal_accounts ac ON a.scope_type='account' AND ac.id=a.scope_id
 LEFT JOIN warehouse.leases l ON (a.scope_type='lease' AND l.id=a.scope_id) OR (a.scope_type='account' AND l.id=ac.lease_id)
 LEFT JOIN warehouse.units lu ON lu.id=l.unit_id
 LEFT JOIN LATERAL(SELECT end_date FROM warehouse.leases fl WHERE fl.unit_id=u.id ORDER BY fl._sequence LIMIT 1) first_lease ON a.business_role='tenant'
 WHERE a.user_id=$1 AND a.revoked_at IS NULL AND a.valid_from<=$3::date AND a.permissions ? $4
)`;
const validGrant=(occurred='NULL')=>`(g.effective_valid_to IS NULL OR g.effective_valid_to>=$3::date OR (g.retain_history IS TRUE AND (${occurred} IS NULL OR ${occurred}<=g.effective_valid_to)))`;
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
  const liveActor=`EXISTS(SELECT 1 FROM warehouse.users actor WHERE actor.id=$1 AND actor.role=$2 AND actor.is_active=1)`;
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
  WHERE ${liveActor} AND ($2<>'worker' OR t.assigned_to=$1) AND ($2='admin' OR EXISTS(
    SELECT 1 FROM grants g WHERE ${validGrant('t.created_at::date')} AND (
      (g.scope_type='property' AND g.scope_id=t.property_id) OR (g.scope_type='unit' AND g.scope_id=t.unit_id) OR
      (g.scope_type='lease' AND g.scope_id=t.lease_id) OR
      (g.scope_type='account' AND CASE WHEN w.account_id IS NOT NULL THEN g.scope_id=w.account_id ELSE g.lease_id=t.lease_id END)
    ))) LIMIT 5001`;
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
