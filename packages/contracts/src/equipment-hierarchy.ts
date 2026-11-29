import { z } from "zod";
const id = z.string().min(1).max(100),
  optionalId = id.nullable().optional(),
  stamp = z.iso.datetime({ offset: true }).optional();
const base = {
  propertyId: id,
  name: z.string().trim().min(1).max(300),
  description: z.string().trim().max(10000).default(""),
  active: z.boolean().default(true),
  updatedAt: stamp,
};
export const equipmentZoneInput = z
  .object({ ...base, buildingId: optionalId })
  .strict();
export const engineeringSystemInput = z
  .object({ ...base, unitId: optionalId, zoneId: optionalId })
  .strict()
  .refine((v) => Boolean(v.unitId) !== Boolean(v.zoneId), {
    message: "Выберите помещение или зону",
    path: ["unitId"],
  });
export const equipmentHierarchyContracts = [
  {
    method: "POST",
    path: /^\/api\/equipment-hierarchy\/zones(?:\/[a-zA-Z0-9-]+)?$/,
    schema: equipmentZoneInput,
  },
  {
    method: "POST",
    path: /^\/api\/equipment-hierarchy\/systems(?:\/[a-zA-Z0-9-]+)?$/,
    schema: engineeringSystemInput,
  },
];
export type EquipmentZone = {
  id: string;
  propertyId: string;
  buildingId: string | null;
  name: string;
  description: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};
export type EngineeringSystem = {
  id: string;
  propertyId: string;
  unitId: string | null;
  zoneId: string | null;
  name: string;
  description: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};
export type EquipmentHierarchy = {
  zones: EquipmentZone[];
  systems: EngineeringSystem[];
  buildings: { id: string; propertyId: string; name: string }[];
};
