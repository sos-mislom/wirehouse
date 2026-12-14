import { DismissibleMessage } from "../../ui";
import { useEffect, useState, type FormEvent } from "react";
import type { TicketRoutingOptions } from "../../../../../packages/contracts/src/ticket-routing";
import type { TicketWorkflow } from "../../../../../packages/contracts/src/business-workflows";
import type { Ticket } from "../../shared/types";
import { isOpenTicket } from "../../../../../packages/contracts/src/domain.js";
import { copy, ticketPriorityOptions } from "../../projectData";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest } from "../../api/client";
import { Button, Input, Select } from "../../ui";
import {
  CustomTicketFields,
  type TicketFieldValues,
} from "./CustomTicketFields";
import "./ticket-routing.css";

const localDate = (value: string | undefined) =>
  value
    ? new Date(Date.parse(value) - new Date(value).getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
    : "";
export function TicketRoutingEditor({
  ticket,
  workflow,
  options,
  onSaved,
  loading = false,
}: {
  ticket: Ticket;
  workflow: Pick<
    TicketWorkflow,
    "teamId" | "reviewerId" | "teamName" | "reviewerName"
  > | null;
  options: TicketRoutingOptions | null;
  onSaved: () => Promise<unknown>;
  /** Show the form's outline while the work order loads, not an empty gap. */
  loading?: boolean;
}) {
  const { session, locale } = useWorkspace();
  const initial = () => ({
    typeId: ticket.ticketTypeId ?? "",
    priority: ticket.priority,
    teamId: workflow?.teamId ?? "",
    reviewerId: workflow?.reviewerId ?? "",
    assigneeId: ticket.assignedTo ?? "",
    equipmentId: ticket.equipmentId ?? "",
    serviceId: ticket.serviceId ?? "",
    visitFrom: localDate(ticket.preferredVisit?.from),
    visitTo: localDate(ticket.preferredVisit?.to),
    customFields: ticket.customFields ?? {},
  });
  const [draft, setDraft] = useState(initial);
  const [baseVersion, setBaseVersion] = useState(ticket.updatedAt);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (dirty) return;
    setDraft(initial());
    setBaseVersion(ticket.updatedAt);
  }, [
    ticket.id,
    ticket.updatedAt,
    workflow?.teamId,
    workflow?.reviewerId,
    dirty,
  ]);
  if (!options || !workflow)
    return loading ? (
      <div className="ticket-work-skeleton" role="status" aria-label={locale === "ru" ? "Загрузка назначения" : "Loading assignment"}>
        <span /><span /><span />
      </div>
    ) : null;
  const ru = locale === "ru",
    selected = options.types.find((row) => row.id === draft.typeId);
  const team = options.teams.find((row) => row.id === draft.teamId);
  const assignees = options.assignees.filter(
    (row) => !team || team.memberIds.includes(row.id),
  );
  const reclassified = draft.typeId !== (ticket.ticketTypeId ?? "");
  const change = (value: Partial<typeof draft>) => {
    setDraft((current) => ({ ...current, ...value }));
    setDirty(true);
    setError("");
    setNotice("");
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !dirty) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const body: Record<string, unknown> = { updatedAt: baseVersion };
      if (draft.priority !== ticket.priority) body.priority = draft.priority;
      if (reclassified && selected)
        Object.assign(body, {
          ticketTypeId: selected.id,
          category: selected.baseCategory,
          customFields: draft.customFields,
        });
      if (reclassified || draft.teamId !== (workflow.teamId ?? ""))
        body.dispatchTeamId = draft.teamId || null;
      if (reclassified || draft.reviewerId !== (workflow.reviewerId ?? ""))
        body.dispatchReviewerId = draft.reviewerId || null;
      if (draft.assigneeId !== (ticket.assignedTo ?? ""))
        body.assignedTo = draft.assigneeId || null;
      if (reclassified && selected?.requiredFields.includes("equipmentId"))
        body.equipmentId = draft.equipmentId || null;
      if (reclassified && selected?.requiredFields.includes("serviceId"))
        body.serviceId = draft.serviceId || null;
      if (reclassified && selected?.requiredFields.includes("preferredVisit"))
        body.preferredVisit = {
          from: new Date(draft.visitFrom).toISOString(),
          to: new Date(draft.visitTo).toISOString(),
        };
      const result = await apiRequest<{ item: Ticket }>(
        `/api/tickets/${ticket.id}`,
        { token: session.token, method: "PUT", body },
      );
      setBaseVersion(result.item.updatedAt);
      await onSaved();
      setDirty(false);
      setNotice(ru ? "Назначение сохранено" : "Assignment saved");
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : ru
            ? "Не удалось сохранить назначение"
            : "Unable to save assignment",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="ticket-routing-form"
      aria-label={ru ? "Назначение заявки" : "Ticket assignment"}
      onSubmit={save}
    >
      <label>
        <span>{ru ? "Тип заявки" : "Ticket type"}</span>
        <Select
          value={draft.typeId}
          disabled={saving || options.locked}
          onChange={(event) => {
            const type = options.types.find(
              (row) => row.id === event.target.value,
            );
            if (!type) return;
            const nextTeam = options.teams.find(
              (row) => row.id === type.teamId,
            );
            change({
              typeId: type.id,
              teamId: type.teamId ?? "",
              reviewerId: type.reviewerId ?? "",
              assigneeId:
                !nextTeam || nextTeam.memberIds.includes(draft.assigneeId)
                  ? draft.assigneeId
                  : "",
              customFields:
                type.id === ticket.ticketTypeId
                  ? (ticket.customFields ?? {})
                  : {},
            });
          }}
        >
          {!selected && (
            <option value={draft.typeId}>
              {ticket.ticketTypeTitle ?? (ru ? "Текущий тип" : "Current type")}
            </option>
          )}
          {options.types.map((row) => (
            <option key={row.id} value={row.id}>
              {row.title}
            </option>
          ))}
        </Select>
      </label>
      {isOpenTicket(ticket.status) && (
        <label>
          <span>{copy[locale].fields.priority}</span>
          <Select value={draft.priority} disabled={saving} onChange={(event) => change({ priority: event.target.value })}>
            {ticketPriorityOptions.map(priority => (
              <option key={priority} value={priority}>{copy[locale].ticketPriorities[priority]}</option>
            ))}
          </Select>
        </label>
      )}
      <label>
        <span>{ru ? "Служба" : "Service team"}</span>
        <Select
          value={draft.teamId}
          disabled={saving || options.locked}
          onChange={(event) => {
            const next = options.teams.find(
              (row) => row.id === event.target.value,
            );
            change({
              teamId: event.target.value,
              assigneeId:
                !next || next.memberIds.includes(draft.assigneeId)
                  ? draft.assigneeId
                  : "",
            });
          }}
        >
          <option value="">{ru ? "Не назначена" : "Unassigned"}</option>
          {workflow.teamId &&
            !options.teams.some((row) => row.id === workflow.teamId) && (
              <option value={workflow.teamId} disabled>
                {workflow.teamName ??
                  (ru ? "Недоступная служба" : "Unavailable team")}
              </option>
            )}
          {options.teams.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </Select>
      </label>
      <label>
        <span>{ru ? "Принимающий" : "Reviewer"}</span>
        <Select
          value={draft.reviewerId}
          disabled={saving || options.locked}
          onChange={(event) => change({ reviewerId: event.target.value })}
        >
          <option value="">{ru ? "Не назначен" : "Unassigned"}</option>
          {workflow.reviewerId &&
            !options.reviewers.some(
              (row) => row.id === workflow.reviewerId,
            ) && (
              <option value={workflow.reviewerId} disabled>
                {workflow.reviewerName ??
                  (ru ? "Недоступный сотрудник" : "Unavailable reviewer")}
              </option>
            )}
          {options.reviewers.map((row) => (
            <option key={row.id} value={row.id}>
              {row.fullName}{row.isRequester && (ru ? " · заявитель" : " · requester")}
            </option>
          ))}
        </Select>
      </label>
      <label>
        <span>{ru ? "Исполнитель" : "Assignee"}</span>
        <Select
          value={draft.assigneeId}
          disabled={saving}
          onChange={(event) => change({ assigneeId: event.target.value })}
        >
          <option value="">{ru ? "Не назначен" : "Unassigned"}</option>
          {ticket.assignedTo &&
            !assignees.some((row) => row.id === ticket.assignedTo) && (
              <option value={ticket.assignedTo} disabled>
                {ticket.assignedToName ??
                  (ru ? "Недоступный исполнитель" : "Unavailable assignee")}
              </option>
            )}
          {assignees.map((row) => (
            <option key={row.id} value={row.id}>
              {row.fullName}
            </option>
          ))}
        </Select>
      </label>
      {reclassified && selected && (
        <>
          {selected.requiredFields.includes("equipmentId") && (
            <label>
              <span>{ru ? "Оборудование" : "Equipment"}</span>
              <Select
                required
                value={draft.equipmentId}
                disabled={saving}
                onChange={(event) =>
                  change({ equipmentId: event.target.value })
                }
              >
                <option value="">{ru ? "Выберите" : "Select"}</option>
                {options.equipment.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {selected.requiredFields.includes("serviceId") && (
            <label>
              <span>{ru ? "Услуга" : "Service"}</span>
              <Select
                required
                value={draft.serviceId}
                disabled={saving}
                onChange={(event) => change({ serviceId: event.target.value })}
              >
                <option value="">{ru ? "Выберите" : "Select"}</option>
                {options.services.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {selected.requiredFields.includes("preferredVisit") && (
            <>
              <label>
                <span>{ru ? "Визит с" : "Visit from"}</span>
                <Input
                  required
                  type="datetime-local"
                  value={draft.visitFrom}
                  disabled={saving}
                  onChange={(event) =>
                    change({ visitFrom: event.target.value })
                  }
                />
              </label>
              <label>
                <span>{ru ? "Визит до" : "Visit until"}</span>
                <Input
                  required
                  type="datetime-local"
                  value={draft.visitTo}
                  disabled={saving}
                  onChange={(event) => change({ visitTo: event.target.value })}
                />
              </label>
            </>
          )}
          {selected.fields.length > 0 && (
            <fieldset disabled={saving}>
              <CustomTicketFields
                definitions={selected.fields}
                values={draft.customFields}
                onChange={(customFields: TicketFieldValues) =>
                  change({ customFields })
                }
              />
            </fieldset>
          )}
        </>
      )}
      {error && (
        <DismissibleMessage message={error} className="notice notice--error" role="alert" />
      )}
      {notice && (
        <p className="field-hint" role="status">
          {notice}
        </p>
      )}
      {dirty && (
        <Button type="submit" variant="primary" busy={saving}>
          {ru ? "Сохранить назначение" : "Save assignment"}
        </Button>
      )}
    </form>
  );
}
