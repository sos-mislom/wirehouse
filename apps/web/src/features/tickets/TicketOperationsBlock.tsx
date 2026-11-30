import { useWorkspace } from "../../app/WorkspaceContext";
import { TicketOperations } from "../operations/TicketOperations";
import { formatDateTime, getSlaState } from "../../shared/format";
import { type Ticket } from "../../shared/types";
import { Checkbox } from "../../ui";
export function TicketOperationsBlock({
  ticket,
  includeContext = true,
}: {
  ticket: Ticket;
  includeContext?: boolean;
}) {
  const {
    locale,
    isManagerShell,
    session,
    overview,
    operations,
    refreshWorkspace,
    setSelectedSection,
    openTicketDetail,
    tickets,
    isTenant,
    canUpdateTickets,
    busyAction,
    toggleChecklistItem,
    pendingChecklistItems,
  } = useWorkspace();

  const slaState = getSlaState(ticket, locale);
  const completedCount = ticket.checklistItems.filter(
    (item) => pendingChecklistItems[`${ticket.id}/${item.id}`] ?? item.completed,
  ).length;

  return (
    <div className="ticket-ops">
      {includeContext && !isManagerShell && session && overview ? (
        <TicketOperations
          token={session.token}
          ticket={ticket}
          overview={overview}
          operations={operations}
          onRefresh={refreshWorkspace}
          onUnit={() => setSelectedSection("portfolio")}
          onTenant={() => setSelectedSection("leases")}
          onTicket={openTicketDetail}
          tickets={tickets}
          readOnly={isTenant}
          canEditLinks={false}
        />
      ) : null}
      <div className="ticket-ops-summary">
        <span className={`status-pill status-pill--${slaState.tone}`}>
          {slaState.label}
        </span>
        <strong>
          {ticket.slaDueAt ? formatDateTime(ticket.slaDueAt, locale) : "—"}
        </strong>
        <small>
          {completedCount}/{ticket.checklistItems.length}{" "}
          {locale === "ru" ? "пунктов" : "items"}
        </small>
      </div>
      <div className="checklist">
        {ticket.checklistItems.map((item) => (
          <Checkbox
            className={
              (pendingChecklistItems[`${ticket.id}/${item.id}`] ?? item.completed)
                ? "checklist-item checklist-item--done"
                : "checklist-item"
            }
            key={item.id}
            checked={pendingChecklistItems[`${ticket.id}/${item.id}`] ?? item.completed}
            description={item.completedByName || undefined}
            disabled={
              !canUpdateTickets || `${ticket.id}/${item.id}` in pendingChecklistItems || busyAction === `ticket-checklist-${item.id}`
            }
            onChange={() => void toggleChecklistItem(ticket.id, item)}
          >
            {item.label}
          </Checkbox>
        ))}
      </div>
    </div>
  );
}
