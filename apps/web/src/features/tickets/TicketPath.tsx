import { type CSSProperties } from "react";
import { slaState } from "../../../../../packages/contracts/src/domain";
import { getSlaState, getTicketStatusLabel } from "../../shared/format";
import type { Locale } from "../../projectData";
import type { Ticket, TicketHistoryEvent } from "../../shared/types";
import type { TicketWorkflow } from "../../../../../packages/contracts/src/business-workflows";
import "./ticket-path.css";

type PathWorkflow = Pick<TicketWorkflow, "state" | "updatedAt" | "ticketId">;

// Основная ветка пути; «Решена» стоит на той же станции, что «Выполнена».
const STATIONS = [
  { id: "new", match: ["new"] },
  { id: "accepted", match: ["accepted"] },
  { id: "in_progress", match: ["in_progress"] },
  { id: "completed", match: ["completed", "resolved"] },
  { id: "closed", match: ["closed"] },
] as const;
const PAUSES = ["waiting_tenant", "deferred"];

const stepOf = (status: string) =>
  STATIONS.findIndex((station) =>
    (station.match as readonly string[]).includes(status),
  );

export function ticketProgress(
  ticket: Ticket,
  workflow: PathWorkflow | null,
  history: TicketHistoryEvent[],
  locale: Locale,
) {
  const events = history
    .filter((e) => e.ticketId === ticket.id && e.toStatus)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = events[0];
  // The list, status history and workflow arrive from separate subscriptions.
  const newerEvent =
    latest && Date.parse(latest.createdAt) > Date.parse(ticket.updatedAt);
  let status = newerEvent ? latest.toStatus! : ticket.status;
  const work = workflow?.ticketId === ticket.id ? workflow : null;
  const state =
    work &&
    (!newerEvent || Date.parse(work.updatedAt) >= Date.parse(latest.createdAt))
      ? work.state
      : undefined;
  if (
    work &&
    Date.parse(work.updatedAt) >=
      Date.parse(newerEvent ? latest.createdAt : ticket.updatedAt)
  ) {
    if (state === "in_progress") status = "in_progress";
    if (state === "awaiting_acceptance" || state === "accepted")
      status = "completed";
    if (state === "closed" || state === "rejected") status = state;
  }
  const approval =
    ["new", "accepted"].includes(status) && state === "awaiting_approval";
  const assigned = status === "new" && Boolean(ticket.assignedTo);
  const refused = status === "deferred" && state === "refused";
  const onHold = state === "paused" && status === "in_progress";
  const paused = PAUSES.includes(status) || onHold;
  const rejected = status === "rejected";
  let current = assigned || approval || refused ? 1 : stepOf(status);
  if (current < 0) {
    const previous = events
      .flatMap((event) => [event.toStatus, event.fromStatus])
      .find((value) => value && stepOf(value) >= 0);
    current = previous ? stepOf(previous) : ticket.startedAt ? 2 : 0;
  }
  const ru = locale === "ru";
  let label = getTicketStatusLabel(status, locale);
  if (assigned) label = ru ? "Назначена" : "Assigned";
  if (approval) label = ru ? "На согласовании" : "Awaiting approval";
  if (refused) label = ru ? "Ожидает переназначения" : "Awaiting reassignment";
  if (onHold) label = ru ? "Приостановлена" : "Paused";
  const reviewing =
    current === 3 && state === "awaiting_acceptance" && !paused && !rejected;
  const accepted =
    current === 3 && state === "accepted" && !paused && !rejected;
  if (reviewing) label = ru ? "На приёмке" : "In review";
  if (accepted) label = ru ? "Выполнена" : "Completed";
  const stationLabel =
    assigned || approval || reviewing || accepted ? label : null;
  const compactStationLabel = approval
    ? ru
      ? "Условия"
      : "Terms"
    : reviewing
      ? ru
        ? "Приёмка"
        : "Review"
      : accepted
        ? ru
          ? "Выполнена"
          : "Done"
        : stationLabel;
  return {
    status,
    label,
    current,
    events,
    paused,
    rejected,
    stationLabel,
    compactStationLabel,
  };
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Путь одной заявки: станции с датами из истории статусов.
 * При открытии линия прорисовывается до текущей станции (один раз).
 * Паузы — ветка от последней станции, отмена обрывает линию.
 */
export function TicketPath({
  ticket,
  progress,
  locale,
}: {
  ticket: Ticket;
  progress: ReturnType<typeof ticketProgress>;
  locale: Locale;
}) {
  const {
    current,
    status,
    events,
    paused,
    rejected,
    stationLabel,
    compactStationLabel,
    label,
  } = progress;
  const reachedAt = STATIONS.map((station, index) =>
    index > current
      ? null
      : index === 0
        ? ticket.createdAt
        : (events.find(
            (event) =>
              event.toStatus &&
              (station.match as readonly string[]).includes(event.toStatus),
          )?.createdAt ?? null),
  );

  const finished = status === "closed";
  const effectiveTicket = { ...ticket, status };
  const overdue = slaState(effectiveTicket).state === "overdue";
  const sla = getSlaState(effectiveTicket, locale);

  const lastPause = events.find(
    (event) => event.toStatus && PAUSES.includes(event.toStatus),
  );

  return (
    <section
      className="ticket-path"
      data-overdue={overdue || undefined}
      data-rejected={rejected || undefined}
      data-paused={paused || undefined}
      aria-label={`Путь заявки: ${label}`}
      style={{ "--current": current } as CSSProperties}
    >
      <ol className="ticket-path__line">
        {STATIONS.map((station, index) => {
          // A station behind the current one with no date in the (loaded)
          // history was skipped, e.g. assigned straight to work: not "done".
          const skipped = index > 0 && index < current && events.length > 0 && !reachedAt[index];
          const state = skipped
            ? "skipped"
            : index < current || (finished && index === current)
              ? "done"
              : index === current
                ? "current"
                : "todo";
          return (
            <li
              key={station.id}
              className="ticket-path__station"
              data-state={state}
              aria-current={index === current ? "step" : undefined}
              style={{ "--i": index } as CSSProperties}
            >
              <span className="ticket-path__dot" aria-hidden="true" />
              <span className="ticket-path__label">
                <span className="ticket-path__label-full">
                  {stationLabel && index === current
                    ? stationLabel
                    : getTicketStatusLabel(station.id, locale)}
                </span>
                <span className="ticket-path__label-compact" aria-hidden="true">
                  {compactStationLabel && index === current
                    ? compactStationLabel
                    : (locale === "ru"
                        ? ["Новая", "Принята", "В работе", "Выполнена", "Закрыта"]
                        : ["New", "Accepted", "Working", "Done", "Closed"])[
                        index
                      ]}
                </span>
              </span>
              <time
                className="ticket-path__time"
                dateTime={reachedAt[index] ?? undefined}
              >
                {reachedAt[index] ? when(reachedAt[index]!) : skipped ? (locale === "ru" ? "пропущен" : "skipped") : "—"}
              </time>
            </li>
          );
        })}
      </ol>

      {(paused || lastPause) && (
        <p className="ticket-path__branch" data-active={paused || undefined}>
          <span className="ticket-path__branch-dot" aria-hidden="true" />
          {paused
            ? lastPause?.toStatus === status
              ? `${label} с ${when(lastPause.createdAt)}`
              : label
            : `Была пауза: ${getTicketStatusLabel(lastPause!.toStatus, locale)}, ${when(lastPause!.createdAt)}`}
        </p>
      )}

      {(rejected || finished || !sla.finished) && (
        <p className="ticket-path__sla" data-tone={sla.tone}>
          {rejected ? "Заявка отменена" : finished ? "Заявка закрыта" : sla.label}
          {ticket.slaDueAt && !finished && !rejected && (
            <span> · срок {when(ticket.slaDueAt)}</span>
          )}
        </p>
      )}
    </section>
  );
}
