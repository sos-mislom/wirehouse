import { useState } from "react";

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
function read(key: string) {
  const filters = { ...initial };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    for (const [field, value] of Object.entries(initial)) {
      if (typeof value === "boolean") {
        if (typeof saved?.[field] === "boolean")
          Object.assign(filters, { [field]: saved[field] });
      } else if (
        typeof saved?.[field] === "string" &&
        saved[field].length <= 300
      ) {
        Object.assign(filters, { [field]: saved[field] });
      }
    }
  } catch {
    /* Storage is optional on managed or private browsers. */
  }
  return filters;
}

/** The owner component remounts on account change. Store the last filter of each user on this device. */
export function useTicketFilters(userId: string) {
  const key = "wirehouse.ticket-filters:" + userId;
  const [filters, setFilters] = useState(() => read(key));
  function store(next: Filters) {
    setFilters(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  }
  function setField<K extends keyof Filters>(field: K, value: Filters[K]) {
    store({ ...filters, [field]: value });
  }
  return { filters, setField, reset: () => store({ ...initial }) };
}
