import { calendarDate, localDay } from "../../shared/calendar";
import { type Ticket } from "../../shared/types";
import { Button, Input } from "../../ui";
import "./ticket-schedule.css";

type Event = {
  ticket: Ticket;
  kind: "Визит" | "Плановый осмотр" | "Срок выполнения" | "Без даты";
  date: Date | null;
  end?: Date;
};
const clock = (date: Date) =>
  date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
const heading = (date: Date) =>
  date.toLocaleDateString("ru-RU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
function dateValue(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}
export function scheduleEvents(tickets: Ticket[], day: string) {
  const items: Event[] = [];
  for (const ticket of tickets) {
    const visit = dateValue(ticket.preferredVisit?.from),
      end = dateValue(ticket.preferredVisit?.to),
      due = dateValue(ticket.slaDueAt);
    const planned = ticket.maintenanceDate ? calendarDate(ticket.maintenanceDate) : null;
    if (planned && Number.isFinite(planned.getTime()))
      items.push({ ticket, kind: "Плановый осмотр", date: planned });
    if (visit)
      items.push({ ticket, kind: "Визит", date: visit, end: end ?? undefined });
    if (due) items.push({ ticket, kind: "Срок выполнения", date: due });
    if (!visit && !due && !planned) items.push({ ticket, kind: "Без даты", date: null });
  }
  return items
    .filter(
      (e) =>
        !day ||
        (e.date && localDay(e.date) <= day && day <= localDay(e.end ?? e.date)),
    )
    .sort(
      (a, b) =>
        (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity) ||
        a.ticket.number.localeCompare(b.ticket.number),
    );
}
export function TicketSchedule({
  events,
  day,
  setDay,
  onOpen,
}: {
  events: Event[];
  day: string;
  setDay: (value: string) => void;
  onOpen: (id: string) => void;
}) {
  const groups = new Map<string, Event[]>();
  for (const event of events) {
    const eventDay = day || (event.date ? localDay(event.date) : "");
    const rows = groups.get(eventDay) ?? [];
    rows.push(event);
    groups.set(eventDay, rows);
  }
  return (
    <section className="ticket-schedule" aria-label="Расписание заявок">
      <div className="ticket-schedule-toolbar">
        <label>
          Дата
          <Input
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </label>
        {day && <Button onClick={() => setDay("")}>Все даты</Button>}
      </div>
      {!groups.size && (
        <p className="empty-state">На выбранные даты заявок нет.</p>
      )}
      {[...groups].map(([key, events]) => (
        <section className="ticket-schedule-day" key={key}>
          <h3>
            {key
              ? heading(new Date(key + "T12:00:00"))
              : "Без назначенной даты"}
          </h3>
          {events.map(({ ticket, kind, date, end }) => (
            <button
              type="button"
              className="ticket-schedule-row"
              key={ticket.id + kind}
              onClick={() => onOpen(ticket.id)}
            >
              <span>
                <strong>
                  {date && day && localDay(date) !== day
                    ? date.toLocaleDateString("ru-RU") + " "
                    : ""}
                  {kind === "Плановый осмотр" ? "Весь день" : date ? clock(date) : "—"}
                  {date &&
                    end &&
                    ` — ${localDay(date) !== localDay(end) ? end.toLocaleDateString("ru-RU") + " " : ""}${clock(end)}`}
                </strong>
                <small>{kind}</small>
              </span>
              <span>
                <strong>{ticket.title}</strong>
                <small>
                  {[
                    ticket.number,
                    ticket.propertyName,
                    ticket.unitNumber,
                    ticket.assignedToName,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
            </button>
          ))}
        </section>
      ))}
    </section>
  );
}
