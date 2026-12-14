import type { Locale } from "../../projectData";
import { getTicketStatus } from "../../shared/format";

/** Ticket status pill with the shared name and colour (see getTicketStatus). */
export function TicketStatus({
  ticket,
  locale,
}: {
  ticket: { status: string; workState?: string | null; assignedTo?: string | null };
  locale: Locale;
}) {
  const { tone, label } = getTicketStatus(ticket, locale);
  return <span className={`status-pill status-pill--${tone}`}>{label}</span>;
}
