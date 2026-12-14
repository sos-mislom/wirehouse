import { useState } from "react";
import type { Ticket } from "../../shared/types";
import type { TicketWorkflow } from "../../../../../packages/contracts/src/business-workflows";
import { Button, Checkbox, IconButton, Input } from "../../ui";
import { ActionIcon } from "./ActionIcon";

type Workflow = Pick<TicketWorkflow, "updatedAt" | "requireBeforePhoto" | "requireAfterPhoto" | "state">;
type DraftItem = { key: string; id: string | null; label: string; completed: boolean };
type Requirements = {
  items: { id: string | null; label: string }[];
  requireBeforePhoto: boolean;
  requireAfterPhoto: boolean;
  workflowUpdatedAt: string;
};
export type RequirementsUpdate = { updatedAt: string; reason: string; workRequirements: Requirements };

function initial(ticket: Ticket, w: Workflow) {
  return {
    updatedAt: ticket.updatedAt, workflowUpdatedAt: w.updatedAt, before: w.requireBeforePhoto, after: w.requireAfterPhoto,
    reason: "", items: ticket.checklistItems.map((item): DraftItem =>
      ({ id: item.id, key: item.id, label: item.label, completed: item.completed })),
  };
}

export function TicketRequirementsEditor({ ticket, workflow, busy, onSave }: {
  ticket: Ticket; workflow: Workflow; busy: boolean;
  onSave: (body: RequirementsUpdate) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<ReturnType<typeof initial> | null>(null);
  const values = draft ?? initial(ticket, workflow);
  const stale = values.updatedAt !== ticket.updatedAt || values.workflowUpdatedAt !== workflow.updatedAt;
  const started = Boolean(ticket.startedAt) || ["in_progress", "paused"].includes(workflow.state);
  return (
    <form className="work-requirements" onSubmit={async event => {
      event.preventDefault();
      if (!draft || busy || stale) return;
      if (await onSave({ updatedAt: draft.updatedAt, reason: draft.reason.trim(),
        workRequirements: { workflowUpdatedAt: draft.workflowUpdatedAt, requireBeforePhoto: draft.before,
          requireAfterPhoto: draft.after, items: draft.items.map(({ id, label }) => ({ id, label: label.trim() })) } }))
        setDraft(null);
    }}>
      <h3>План работы</h3>
      <fieldset disabled={busy || stale}>
        <legend>Чек-лист</legend>
        {values.items.map((item, index) => (
          <div className="work-requirements-row" key={item.key}>
            {item.completed ? (
              <span>✓ {item.label}</span>
            ) : (
              <>
                <Input aria-label={`Пункт ${index + 1}`} value={item.label} required maxLength={300}
                  onChange={event => setDraft({ ...values,
                    items: values.items.map(row => row.key === item.key ? { ...row, label: event.target.value } : row) })} />
                <IconButton type="button" label={`Удалить пункт ${index + 1}`}
                  onClick={() => setDraft({ ...values, items: values.items.filter(row => row.key !== item.key) })}>
                  <ActionIcon name="delete" />
                </IconButton>
              </>
            )}
          </div>
        ))}
        <Button type="button" disabled={values.items.length >= 100}
          onClick={() => setDraft({ ...values, items: [...values.items, { key: crypto.randomUUID(), id: null, label: "", completed: false }] })}>
          Добавить пункт
        </Button>
      </fieldset>
      <fieldset disabled={busy || stale}>
        <legend>Обязательные фотографии</legend>
        <Checkbox name="before" checked={values.before} disabled={started && !workflow.requireBeforePhoto}
          onChange={event => setDraft({ ...values, before: event.target.checked })}>До начала работ</Checkbox>
        <Checkbox name="after" checked={values.after} onChange={event => setDraft({ ...values, after: event.target.checked })}>После выполнения</Checkbox>
      </fieldset>
      {draft && (
        <>
          <label>Причина изменения
            <Input required maxLength={500} disabled={busy || stale} value={values.reason}
              onChange={event => setDraft({ ...values, reason: event.target.value })} />
          </label>
          {stale && <p role="status">Заявка изменилась. Откройте актуальный план.</p>}
          <div className="mvp-actions">
            {stale
              ? <Button type="button" onClick={() => setDraft(null)}>Открыть актуальный план</Button>
              : <><Button type="submit" variant="primary" busy={busy} disabled={!draft.reason.trim()}>Сохранить план</Button>
                <Button type="button" disabled={busy} onClick={() => setDraft(null)}>Отмена</Button></>}
          </div>
        </>
      )}
    </form>
  );
}
