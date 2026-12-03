// Resolve exactly the current assignment scopes. A retained expired assignment
// may read historical records; it never turns into a property-wide grant.
export const grants=`WITH grants AS (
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
 AND (a.business_role<>'tenant' OR l.stage IS DISTINCT FROM 'terminated')
)`;
export const validGrant=(occurred='NULL')=>`(g.effective_valid_to IS NULL OR g.effective_valid_to>=$3::date OR (g.retain_history IS TRUE AND (${occurred} IS NULL OR ${occurred}<=g.effective_valid_to)))`;
export const liveActor=`EXISTS(SELECT 1 FROM warehouse.users actor WHERE actor.id=$1 AND actor.role=$2 AND actor.is_active=1)`;

export const visibleTicket = `${liveActor} AND ($2<>'worker' OR t.assigned_to=$1) AND ($2='admin' OR EXISTS(
    SELECT 1 FROM grants g WHERE ${validGrant("(t.created_at AT TIME ZONE 'UTC')::date")} AND (
      (g.scope_type='property' AND g.scope_id=t.property_id) OR (g.scope_type='unit' AND g.scope_id=t.unit_id) OR
      (g.scope_type='lease' AND g.scope_id=t.lease_id) OR
      (g.scope_type='account' AND CASE WHEN w.account_id IS NOT NULL THEN g.scope_id=w.account_id ELSE g.lease_id=t.lease_id END)
    )))`;
