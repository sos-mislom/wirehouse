import { businessError } from "./accounting.js";
const scopes = {
  property: "properties",
  unit: "units",
  lease: "leases",
  account: "personal_accounts",
};
const documentTypes = new Set([
  "properties",
  "buildings",
  "units",
  "equipment",
  "leases",
  "personal_accounts",
  "tickets",
  "meters",
]);
export function assertBusinessReferences(data) {
  const ids = new Map(
    Object.entries(data).map(([key, rows]) => [
      key,
      new Set(rows.map((r) => r.id)),
    ]),
  );
  const exists = (table, id) => ids.get(table)?.has(id);
  for(const zone of data.equipment_zones??[]){
    if(zone.buildingId&&data.buildings.find((b)=>b.id===zone.buildingId)?.propertyId!==zone.propertyId)throw businessError('Зона и строение относятся к разным объектам',409,'EQUIPMENT_CONTEXT_MISMATCH');
  }
  for(const system of data.engineering_systems??[]){
    const location=system.unitId?data.units.find((u)=>u.id===system.unitId):data.equipment_zones.find((z)=>z.id===system.zoneId);
    if(Boolean(system.unitId)===Boolean(system.zoneId)||(location?.property_id??location?.propertyId)!==system.propertyId)throw businessError('Место установки системы относится к другому объекту',409,'EQUIPMENT_CONTEXT_MISMATCH');
  }
  for(const equipment of data.equipment??[]){
    const zone=equipment.zoneId&&data.equipment_zones.find((z)=>z.id===equipment.zoneId),system=equipment.systemId&&data.engineering_systems.find((s)=>s.id===equipment.systemId);
    if(equipment.zoneId&&zone?.propertyId!==equipment.propertyId || equipment.systemId&&(!system||system.propertyId!==equipment.propertyId||(system.unitId??null)!==(equipment.unitId??null)||(system.zoneId??null)!==(equipment.zoneId??null)))throw businessError('Оборудование и система должны иметь общее место установки',409,'EQUIPMENT_CONTEXT_MISMATCH');
  }
  for (const team of data.service_teams)
    if (team.memberIds.some((id) => !exists("users", id)))
      throw businessError("Участник службы не найден", 409, "LINKED_DISPATCH");
  for (const rule of data.dispatch_rules)
    if (
      data.service_teams.find((t) => t.id === rule.teamId)?.propertyId !==
      rule.propertyId
    )
      throw businessError(
        "Служба другого объекта",
        409,
        "DISPATCH_CONTEXT_MISMATCH",
      );
  for (const workflow of data.ticket_workflows)
    if (
      workflow.teamId &&
      data.service_teams.find((t) => t.id === workflow.teamId)?.propertyId !==
        data.tickets.find((t) => t.id === workflow.ticketId)?.property_id
    )
      throw businessError(
        "Служба процесса другого объекта",
        409,
        "DISPATCH_CONTEXT_MISMATCH",
      );
  for (const row of data.ticket_workflows)
    if (
      row.estimateId &&
      data.estimates.find((e) => e.id === row.estimateId)?.ticketId !==
        row.ticketId
    )
      throw businessError(
        "Смета должна относиться к заявке процесса",
        409,
        "ESTIMATE_CONTEXT_MISMATCH",
      );
  for (const row of data.user_assignments)
    if (!exists(scopes[row.scopeType], row.scopeId))
      throw businessError(
        "Нельзя удалить запись с историей назначенного доступа",
        409,
        "LINKED_ACCESS",
      );
  for (const row of data.external_links)
    if (
      (!documentTypes.has(row.entityType) && row.entityType !== "tenants") ||
      !exists(row.entityType, row.localId)
    )
      throw businessError(
        "Нельзя удалить запись, сопоставленную с источником учета",
        409,
        "LINKED_ACCOUNTING",
      );
  for (const row of data.document_links)
    if (
      !(documentTypes.has(row.entityType) || row.entityType === "maintenance_plans") ||
      !exists(row.entityType, row.entityId)
    )
      throw businessError(
        "Нельзя удалить запись со связанными документами",
        409,
        "LINKED_DOCUMENTS",
      );
}
