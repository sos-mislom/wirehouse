import type { ServiceUnit } from "../../../../../packages/contracts/src/service-analytics";

export const serviceUnitLabels: Record<ServiceUnit, string> = {
  m2: "м²", equipment_unit: "Единица оборудования", m3: "м³", kwh: "кВт·ч",
  hour: "Час", piece: "Штука", fixed: "Фиксированная сумма",
};
type Service = { id: string; propertyId?: string; name?: string; code?: string | null; parentId?: string | null };
export const serviceLabel = (service: Service) => `${service.code ? `${service.code} · ` : ""}${service.name || "Услуга"}`;
export const serviceUnitLabel = (unit?: string | null) => unit === "шт" ? serviceUnitLabels.piece : serviceUnitLabels[unit as ServiceUnit] ?? "Не указана";

/** The current node and its whole branch cannot become its own parent. */
export function serviceParentCandidates(services: Service[], propertyId: string, editingId?: string) {
  const excluded = new Set(editingId ? [editingId] : []);
  let grew = true;
  while (grew) {
    grew = false;
    for (const service of services) {
      if (service.parentId && excluded.has(service.parentId) && !excluded.has(service.id)) {
        excluded.add(service.id); grew = true;
      }
    }
  }
  return services.filter(service => service.propertyId === propertyId && !excluded.has(service.id));
}
