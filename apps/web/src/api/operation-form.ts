import type { OperationKind } from "../../../../packages/contracts/src/requests.ts";
const fields: Record<OperationKind | "users", readonly string[]> = {
  equipment: [
    'zoneId','systemId',
    "propertyId",
    "name",
    "updatedAt",
    "unitId",
    "responsibleId",
    "type",
    "serialNumber",
    "specifications",
    "warrantyUntil",
    "cost",
    "photoUrl",
    "status",
  ],
  services: [
    "propertyId",
    "name",
    "updatedAt",
    "paid",
    "hourlyRate",
    "basePrice",
    "description",
    "specialty",
    "active",
  ],
  plans: [
    "planYear",
    "quantity",
    "responsibleTeamId",
    "normHours",
    "materials",
    "qualification",
    "templateId",
    "templateVersion",
    "recurrence",
    "intervalCount",
    "leadDays",
    "endDate",
    "propertyId",
    "name",
    "updatedAt",
    "unitId",
    "responsibleId",
    "equipmentId",
    "nextDate",
    "checklist",
    "instructions",
    "active",
  ],
  meters: [
    "accountId",
    "propertyId",
    "name",
    "updatedAt",
    "unitId",
    "scope",
    "resource",
    "serialNumber",
    "tariff",
    "initialValue",
    "responsibleId",
    "active",
    "commissionedOn","coefficient","digits","decimalPlaces","maxConsumption",
  ],
  news: [
    'filters','sendNow','previewHash',
    "propertyId",
    "name",
    "updatedAt",
    "content",
    "tone",
    "audience",
    "published",
    "expiresAt",
  ],
  expenses: ["propertyId", "name", "updatedAt", "amount", "date", "category"],
  floorplans: ["propertyId", "name", "updatedAt", "image", "markers"],
  users: [
    "permissions",
    "fullName",
    "email",
    "password",
    "phone",
    "role",
    "propertyId",
    "specialty",
    "isActive",
  ],
};
const numericFields = new Set([
  "planYear",
  "quantity",
  "normHours",
  "intervalCount",
  "leadDays",
  "cost",
  "hourlyRate",
  "basePrice",
  "tariff",
  "initialValue",
  "amount",
  "coefficient","digits","decimalPlaces","maxConsumption",
]);
const nullableFields = new Set([
  "responsibleTeamId",
  "templateId",
  "endDate",
  "unitId",
  'zoneId','systemId',
  "responsibleId",
  "equipmentId",
  "warrantyUntil",
  "expiresAt",
  "propertyId",
  "commissionedOn","maxConsumption",
]);
/** Convert the editable form to its write DTO; server-owned fields never leave the UI. */
export function operationFormDto(kind: string, draft: Record<string, unknown>) {
  const keys = fields[kind as keyof typeof fields];
  if (!keys) throw new Error("Неизвестный тип формы");
  const dto: Record<string, unknown> = {};
  for (const key of keys) {
    let value = draft[key];
    if (
      key === "accountId" &&
      (draft.id || draft.scope !== "individual" || !value)
    )
      continue;
    if (value === undefined || (key === "password" && value === "")) continue;
    if (nullableFields.has(key) && (value === "" || value === null)) value=null;
    else if (numericFields.has(key))
      value = value === "" ? undefined : Number(value);
    if (nullableFields.has(key) && value === "") value = null;
    if (key === "checklist" && typeof value === "string")
      value = value
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean);
    dto[key] = value;
  }
  return dto;
}
