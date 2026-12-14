import { useWorkspace } from "../../app/WorkspaceContext";
import type { Overview, Property } from "../../shared/types";

/**
 * Properties the user sees (units, tickets) but whose leases, tenants and
 * payments are outside their access. Without saying so, those screens read
 * "0 арендаторов" and "договоры не заканчиваются" for an occupied building.
 */
export function financeHiddenProperties(
  overview: Overview,
  role: string,
  propertyId?: string | null,
): Property[] {
  if (!["admin", "manager"].includes(role) || !overview.financePropertyIds) return [];
  const allowed = new Set(overview.financePropertyIds);
  const unitProperty = new Map(overview.units.map((unit) => [unit.id, unit.propertyId]));
  const withVisibleLeases = new Set(
    overview.leases.map((lease) => unitProperty.get(lease.unitId)).filter(Boolean),
  );
  return overview.properties.filter(
    (property) =>
      !allowed.has(property.id) &&
      !withVisibleLeases.has(property.id) &&
      (!propertyId || propertyId === "all" || property.id === propertyId),
  );
}

export const financeHiddenText = (properties: Property[]) =>
  `${properties.length === 1 ? `По объекту «${properties[0].name}»` : `По объектам ${properties.map((p) => `«${p.name}»`).join(", ")}`} у вас нет доступа к договорам, арендаторам и платежам, поэтому здесь они не показываются. Доступ выдаёт администратор.`;

export function FinanceAccessNotice({ propertyId }: { propertyId?: string | null }) {
  const { overview, session } = useWorkspace();
  if (!overview || !session) return null;
  const hidden = financeHiddenProperties(overview, session.user.role, propertyId);
  if (!hidden.length) return null;
  return (
    <p className="notice finance-access-notice" role="note">
      {financeHiddenText(hidden)}
    </p>
  );
}
