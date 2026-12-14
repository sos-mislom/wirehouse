import { useWorkspace } from "../../app/WorkspaceContext";
import { TicketOperations } from "../operations/TicketOperations";
import { formatDateTime, getSlaState } from "../../shared/format";
import { type Ticket } from "../../shared/types";
import { Checkbox } from "../../ui";
export function TicketOperationsBlock({
  ticket,
  workflow,
  includeContext = true,
}: {
  ticket: Ticket;
  workflow: { item: { state: string } | null; capabilities: { execute: boolean } };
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

  const canEditChecklist = canUpdateTickets && workflow.capabilities.execute &&
    workflow.item && !["awaiting_acceptance", "accepted", "closed"].includes(workflow.item.state);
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
        {/* Inside the ticket card the deadline is already in the header and «Сроки». */}
        {includeContext && (
          <>
            <span className={`status-pill status-pill--${slaState.tone}`}>
              {slaState.label}
            </span>
            <strong>
              {ticket.slaDueAt ? formatDateTime(ticket.slaDueAt, locale) : "—"}
            </strong>
          </>
        )}
        {ticket.checklistItems.length > 0 && <small>
          {completedCount}/{ticket.checklistItems.length}{" "}
          {locale === "ru" ? "пунктов" : "items"}
        </small>}
      </div>
      <ul className="checklist">
        {ticket.checklistItems.map((item) => {
          const itemKey = `${ticket.id}/${item.id}`;
          const completed = pendingChecklistItems[itemKey] ?? item.completed;
          return (
            <li key={item.id}>
              {canEditChecklist ? (
                <Checkbox
                  className={completed ? "checklist-item checklist-item--done" : "checklist-item"}
                  checked={completed}
                  description={item.completedByName || undefined}
                  disabled={itemKey in pendingChecklistItems || busyAction === `ticket-checklist-${item.id}`}
                  onChange={() => void toggleChecklistItem(ticket.id, item)}
                >
                  <span className={item.required ? "required-label" : undefined}>
                    {item.label}
                  </span>
                </Checkbox>
              ) : (
                <span className="checklist-result">
                  <span role="img" aria-label={completed
                    ? (locale === "ru" ? "Выполнено" : "Completed")
                    : (locale === "ru" ? "Ожидает выполнения" : "Pending")}>
                    {completed ? "✓" : "·"}
                  </span>
                  <span>
                    <span className={item.required ? "required-label" : undefined}>
                      {item.label}
                    </span>
                    {item.completedByName && <small>{item.completedByName}</small>}
                  </span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
