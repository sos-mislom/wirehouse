type SearchRow = {
  status: string;
  category: string;
  unitId: string;
  createdBy: string;
  createdAt: string;
  number: string;
  title: string;
  description: string;
  propertyName?: string | null;
  unitNumber?: string | null;
  tenantName?: string | null;
  createdByName?: string | null;
  assignedToName?: string | null;
  propertyId?: string; tenantId?:string|null; serviceId?:string|null;
  assignedTo?:string|null;priority?:string;sourceChannel?:string;
  slaDueAt?:string|null;
};
export function filterTickets<T extends SearchRow>(
  tickets: T[],
  params: URLSearchParams,
  at=Date.now(),
): T[] {
  const query = (params.get("q") ?? "").slice(0, 300).toLocaleLowerCase("ru"),
    from = params.get("from"),
    to = params.get("to");
  return tickets.filter(
    (t) =>
      (!params.get("status") || t.status === params.get("status")) &&
      (!params.get('propertyId')||t.propertyId===params.get('propertyId'))&&
      (!params.get('tenantId')||t.tenantId===params.get('tenantId'))&&
      (!params.get('serviceId')||t.serviceId===params.get('serviceId'))&&
      (!params.get('priority')||t.priority===params.get('priority'))&&
      (!params.get('sourceChannel')||t.sourceChannel===params.get('sourceChannel'))&&
      (!params.get('assignedTo')||(params.get('assignedTo')==='unassigned'?!t.assignedTo:t.assignedTo===params.get('assignedTo')))&&
      (params.get('overdue')!=='true'||(!['closed','resolved','completed','rejected'].includes(t.status)&&Boolean(t.slaDueAt)&&Date.parse(t.slaDueAt!)<at))&&
      (params.get("archive") !== "true" ||
        ["closed", "rejected", "completed", "resolved"].includes(t.status)) &&
      (!params.get("category") || t.category === params.get("category")) &&
      (!params.get("unitId") || t.unitId === params.get("unitId")) &&
      (!params.get("createdBy") || t.createdBy === params.get("createdBy")) &&
      (!from || t.createdAt.slice(0, 10) >= from) &&
      (!to || t.createdAt.slice(0, 10) <= to) &&
      (!query ||
        [
          t.number,
          t.title,
          t.description,
          t.propertyName,
          t.unitNumber,
          t.tenantName,
          t.createdByName,
          t.assignedToName,
          t.category,
        ]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase("ru")
          .includes(query)),
  );
}
