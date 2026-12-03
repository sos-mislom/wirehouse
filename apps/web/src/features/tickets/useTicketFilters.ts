import { usePrivateFilters } from "../../platform/private-filters";

const initial = {
  query: "",
  from: "",
  to: "",
  category: "",
  unitId: "",
  applicant: "",
  propertyId: "",
  tenantId: "",
  serviceId: "",
  priority: "",
  assignedTo: "",
  sourceChannel: "",
  scheduleDate: "",
  overdue: false,
  archive: false,
};
type Filters = typeof initial;
function decode(saved: Record<string, unknown>) {
  const filters = { ...initial };
  for (const [field, value] of Object.entries(initial)) {
    if (typeof value === "boolean") {
      if (typeof saved?.[field] === "boolean")
        Object.assign(filters, { [field]: saved[field] });
    } else if (
      typeof saved?.[field] === "string" &&
      (saved[field] as string).length <= 300
    ) {
      Object.assign(filters, { [field]: saved[field] });
    }
  }
  return filters;
}

/** The owner component remounts on account change. Store the last filter of each user on this device. */
export function useTicketFilters(userId: string) {
  const key = "wirehouse.ticket-filters:" + userId;
  const [filters, store] = usePrivateFilters(key, "localStorage", decode);
  function setField<K extends keyof Filters>(field: K, value: Filters[K]) {
    store({ ...filters, [field]: value });
  }
  return { filters, setField, reset: () => store({ ...initial }) };
}
