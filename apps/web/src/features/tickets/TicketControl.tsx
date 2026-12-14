import { useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest } from "../../api/client";
import { Button, IconButton, Input, Select, Textarea } from "../../ui";
import { ActionIcon, Feedback, useResource } from "../business/shared";
import type { Ticket } from "../../shared/types";
import { formatDuration } from "../../shared/format";
import { isOpenTicket } from "../../../../../packages/contracts/src/domain.js";
import type {
  TicketRelations,
  TicketSla,
} from "../../../../../packages/contracts/src/ticket-oversight";
import type { TicketFieldDefinition } from "../../../../../packages/contracts/src/ticket-catalog";
import {
  CustomTicketFields,
  type TicketFieldValues,
} from "./CustomTicketFields";
import "./ticket-control.css";

type Control = {
  capabilities: { edit: boolean };
  sla: TicketSla | null;
  relations: TicketRelations;
  preferredVisit: { from: string; to: string } | null;
  ticketTypeTitle: string | null;
  fieldDefinitions: TicketFieldDefinition[];
  customFields: TicketFieldValues;
};
const date = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const local = (value: string | null) => {
  if (!value) return "";
  const time = new Date(value);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
};

export function TicketControl({
  ticket,
  mode,
  onAcknowledge,
  canAcknowledge = false,
}: {
  ticket: Ticket;
  mode: "timing" | "context";
  onAcknowledge?: () => Promise<unknown>;
  canAcknowledge?: boolean;
}) {
  const { session, tickets, openTicketDetail, refreshWorkspace } =
    useWorkspace();
  const resource = useResource<Control>(
    session.token,
    `/api/tickets/${ticket.id}/control`,
    {
      capabilities: { edit: false },
      sla: null,
      relations: { parent: null, children: [] },
      preferredVisit: null,
      ticketTypeTitle: null,
      fieldDefinitions: [],
      customFields: {},
    },
  );
  const [editingDeadline, setEditingDeadline] = useState(false),
    [editingParent, setEditingParent] = useState(false),
    [editingFields, setEditingFields] = useState(false);
  const [due, setDue] = useState(local(ticket.slaDueAt)),
    [reason, setReason] = useState(""),
    [parentId, setParentId] = useState(""),
    [kind, setKind] = useState<"parent" | "repeat">("repeat"),
    [values, setValues] = useState<TicketFieldValues>({});
  const staff = resource.data.capabilities.edit,
    sla = resource.data.sla;
  const save = async (path: string, body: unknown) => {
    const success = await resource.run(async () => {
      await apiRequest(path, {
        token: session.token,
        method: path.endsWith("/parent") ? "POST" : "PUT",
        body,
      });
      await refreshWorkspace(ticket.id);
    });
    if (success) {
      setEditingDeadline(false);
      setEditingParent(false);
      setEditingFields(false);
      setReason("");
    }
  };
  return (
    <section className="ticket-control">
      <Feedback {...resource} />
      {mode === "timing" ? (
        <>
          <div className="section-heading">
            <h3>Сроки</h3>
            {staff && !editingDeadline && !["closed", "rejected"].includes(ticket.status) && (
              <IconButton
                label="Изменить срок"
                onClick={() => {
                  setDue(local(sla?.completion.dueAt ?? ticket.slaDueAt));
                  setEditingDeadline(true);
                }}
              >
                <ActionIcon name="edit" />
              </IconButton>
            )}
          </div>
          <dl className="ticket-context-facts ticket-clock-facts">
            {(["reaction", "completion"] as const).map((clock) => {
              const metric = sla?.[clock];
              return (
                <div key={clock}>
                  <dt>
                    {clock === "reaction" ? "Реакция до" : "Выполнение до"}
                  </dt>
                  <dd>
                    {clock === "reaction" && !sla?.tracking
                      ? "Не задан"
                      : date(metric?.dueAt ?? null)}
                    {metric?.finishedAt && (
                      <span className="field-hint">
                        {clock === "reaction"
                          ? "Ответили"
                          : "Результат передан"}
                        : {date(metric.finishedAt)}
                      </span>
                    )}
                    {/* An open overdue completion is already in the ticket header. */}
                    {metric?.overdue && (metric.finishedAt || clock === "reaction" || !isOpenTicket(ticket.status)) && (
                      <span className="ticket-clock-breach">
                        {metric.finishedAt ||
                        (clock === "completion" && !isOpenTicket(ticket.status))
                          ? `${clock === "reaction" ? "Ответили" : "Выполнено"} с опозданием на ${formatDuration(metric.overdueMinutes / 60, "ru")}`
                          : `Просрочено ${formatDuration(metric.overdueMinutes / 60, "ru")}`}
                      </span>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          {sla?.paused && (
            <p className="notice">Отсчёт приостановлен · {sla.pauseReason}</p>
          )}
          {canAcknowledge &&
            !["closed", "rejected"].includes(ticket.status) &&
            sla?.tracking &&
            !sla.reaction?.finishedAt && (
              <Button
                variant="secondary"
                busy={resource.busy}
                onClick={() =>
                  void resource.run(async () => {
                    await onAcknowledge?.();
                  }, "")
                }
              >
                Подтвердить получение
              </Button>
            )}
          {editingDeadline && (
            <form
              className="business-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save(`/api/tickets/${ticket.id}`, {
                  slaDueAt: new Date(due).toISOString(),
                  reason,
                  updatedAt: ticket.updatedAt,
                });
              }}
            >
              <label>
                <span>Новый срок</span>
                <Input
                  required
                  type="datetime-local"
                  value={due}
                  onChange={(event) => setDue(event.target.value)}
                />
              </label>
              <label>
                <span>Причина переноса</span>
                <Textarea
                  required
                  maxLength={2000}
                  rows={2}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <div className="button-row">
                <Button type="submit" busy={resource.busy}>
                  Сохранить
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setEditingDeadline(false)}
                >
                  Отмена
                </Button>
              </div>
            </form>
          )}
        </>
      ) : (
        <>
          <dl className="ticket-context-facts">
            <div>
              <dt>Тип обращения</dt>
              <dd>{resource.data.ticketTypeTitle ?? "—"}</dd>
            </div>
            {resource.data.preferredVisit && (
              <div>
                <dt>Удобное время визита</dt>
                <dd>
                  {date(resource.data.preferredVisit.from)} —{" "}
                  {date(resource.data.preferredVisit.to)}
                </dd>
              </div>
            )}
            <CustomTicketFields
              readOnly
              definitions={resource.data.fieldDefinitions}
              values={resource.data.customFields}
            />
          </dl>
          {staff &&
            resource.data.fieldDefinitions.length > 0 &&
            !editingFields && (
              <Button
                variant="secondary"
                onClick={() => {
                  setValues(resource.data.customFields);
                  setEditingFields(true);
                }}
              >
                Изменить сведения
              </Button>
            )}
          {editingFields && (
            <form
              className="business-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save(`/api/tickets/${ticket.id}`, {
                  customFields: values,
                  updatedAt: ticket.updatedAt,
                });
              }}
            >
              <CustomTicketFields
                definitions={resource.data.fieldDefinitions}
                values={values}
                onChange={setValues}
              />
              <div className="button-row">
                <Button type="submit" busy={resource.busy}>
                  Сохранить
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setEditingFields(false)}
                >
                  Отмена
                </Button>
              </div>
            </form>
          )}
          <div className="section-heading">
            <h3>Связанные заявки</h3>
            {staff && !editingParent && (
              <IconButton
                label="Связать с заявкой"
                onClick={() => {
                  setParentId(resource.data.relations.parent?.id ?? "");
                  setKind(resource.data.relations.parent?.kind ?? "repeat");
                  setEditingParent(true);
                }}
              >
                <ActionIcon name="link" />
              </IconButton>
            )}
          </div>
          {resource.data.relations.parent && (
            <div className="ticket-related-item">
              <span>
                {resource.data.relations.parent.kind === "repeat"
                  ? "Повторное обращение к"
                  : "Основание"}
              </span>
              <Button
                variant="text"
                onClick={() =>
                  openTicketDetail(resource.data.relations.parent!.id)
                }
              >
                {resource.data.relations.parent.number} ·{" "}
                {resource.data.relations.parent.title}
              </Button>
            </div>
          )}
          {resource.data.relations.children.map((child) => (
            <div className="ticket-related-item" key={child.id}>
              <span>
                {child.kind === "repeat"
                  ? "Повторное обращение"
                  : "Дочерняя заявка"}
              </span>
              <Button variant="text" onClick={() => openTicketDetail(child.id)}>
                {child.number} · {child.title}
              </Button>
            </div>
          ))}
          {!resource.data.relations.parent &&
            !resource.data.relations.children.length && (
              <p className="field-hint">Связанных заявок пока нет</p>
            )}
          {editingParent && (
            <form
              className="business-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save(`/api/tickets/${ticket.id}/parent`, {
                  parentId: parentId || null,
                  kind,
                  reason,
                  updatedAt: ticket.updatedAt,
                });
              }}
            >
              <label>
                <span>Связь</span>
                <Select
                  value={kind}
                  onChange={(event) =>
                    setKind(event.target.value as typeof kind)
                  }
                >
                  <option value="repeat">Повторное обращение</option>
                  <option value="parent">Дочерняя заявка</option>
                </Select>
              </label>
              <label>
                <span>Исходная заявка</span>
                <Select
                  value={parentId}
                  onChange={(event) => setParentId(event.target.value)}
                >
                  <option value="">Без связи</option>
                  {tickets
                    .filter(
                      (row) =>
                        row.id !== ticket.id &&
                        row.propertyId === ticket.propertyId &&
                        row.tenantId === ticket.tenantId,
                    )
                    .map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.number} · {row.title}
                      </option>
                    ))}
                </Select>
              </label>
              <label>
                <span>Причина</span>
                <Textarea
                  required
                  maxLength={2000}
                  rows={2}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <div className="button-row">
                <Button type="submit" busy={resource.busy}>
                  Сохранить
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setEditingParent(false)}
                >
                  Отмена
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
