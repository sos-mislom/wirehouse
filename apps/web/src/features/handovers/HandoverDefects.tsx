import { useState, type FormEvent } from "react";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { Button, Input, Select, Textarea } from "../../ui";
import { Feedback } from "../business/shared";
import {
  DocumentPicker,
  PinnedDocument,
  selectedDocument,
} from "./HandoverDocuments";
import { useCandidates } from "./HandoverPlanForm";
import {
  defectLabels,
  displayTime,
  field,
  inputTime,
  type Defect,
  type Inspection,
  type Save,
} from "./model";

type Props = { item: Inspection; writable: boolean; busy: boolean; save: Save };
function DefectForm({
  item,
  defect,
  busy,
  save,
  onDone,
}: Pick<Props, "item" | "busy" | "save"> & {
  defect?: Defect;
  onDone: () => void;
}) {
  const { session, tickets } = useWorkspace();
  const candidates = useCandidates(session.token, item.unitId, item.leaseId);
  const [requestId] = useState(() => crypto.randomUUID());
  const [uploading, setUploading] = useState(false);
  const responsible = candidates.data.items.filter((user) => user.responsible);
  const canLink = hasPermission(session.user, "tickets.write");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploading) return;
    const form = new FormData(event.currentTarget),
      photo = selectedDocument(form),
      dueAt = field(form, "dueAt");
    const common = {
      title: field(form, "title"),
      description: field(form, "description"),
      responsibleId: field(form, "responsibleId") || null,
      dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      documents: photo ? [photo] : [],
    };
    const ok = defect
      ? await save(`/defects/${defect.id}`, "PUT", {
          ...common,
          reason: field(form, "reason"),
          ticketId: canLink ? field(form, "ticketId") || null : defect.ticketId,
        })
      : await save("/defects", "POST", {
          ...common,
          requestId,
          checklistItemId: field(form, "checklistItemId") || null,
        });
    if (ok) onDone();
  }
  const scopedTickets = tickets.filter(
    (row) => row.unitId === item.unitId && row.leaseId === item.leaseId,
  );
  return (
    <form className="handover-form" onSubmit={submit}>
      <label>
        Замечание
        <Input
          required
          name="title"
          defaultValue={defect?.title}
          maxLength={300}
        />
      </label>
      <label>
        Описание
        <Textarea
          name="description"
          rows={2}
          defaultValue={defect?.description}
          maxLength={4000}
        />
      </label>
      {!defect && (
        <label>
          Пункт осмотра
          <Select name="checklistItemId">
            <option value="">Отдельное замечание</option>
            {item.checklist.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
          </Select>
        </label>
      )}
      <label>
        Ответственный
        <Select name="responsibleId" defaultValue={defect?.responsibleId ?? ""}>
          <option value="">Не назначен</option>
          {defect?.responsibleId &&
            !responsible.some((row) => row.id === defect.responsibleId) && (
              <option value={defect.responsibleId}>
                Текущий ответственный
              </option>
            )}
          {responsible.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </Select>
      </label>
      <Feedback error={candidates.error} />
      <label>
        Срок устранения
        <Input
          type="datetime-local"
          name="dueAt"
          defaultValue={defect?.dueAt ? inputTime(defect.dueAt) : ""}
        />
      </label>
      {defect && canLink && (
        <label>
          Связанная заявка
          <Select name="ticketId" defaultValue={defect.ticketId || ""}>
            <option value="">Без заявки</option>
            {defect.ticketId &&
              !scopedTickets.some((row) => row.id === defect.ticketId) && (
                <option value={defect.ticketId}>Текущая заявка</option>
              )}
            {scopedTickets.map((row) => (
              <option key={row.id} value={row.id}>
                {row.number} · {row.title}
              </option>
            ))}
          </Select>
        </label>
      )}
      <DocumentPicker item={item} category="photo" onBusy={setUploading} />
      {defect && (
        <label>
          Причина изменения
          <Input required name="reason" maxLength={4000} />
        </label>
      )}
      <div className="ui-actions">
        <Button type="submit" variant="primary" busy={busy || uploading}>
          Сохранить замечание
        </Button>
        <Button disabled={busy || uploading} onClick={onDone}>
          Отмена
        </Button>
      </div>
    </form>
  );
}

export function HandoverDefects({ item, writable, busy, save }: Props) {
  const [editing, setEditing] = useState("");
  const { session, overview, tickets } = useWorkspace();
  const canTicket = hasPermission(session.user, "tickets.write");
  return (
    <section className="business-stack" aria-label="Замечания осмотра">
      {writable && !editing && (
        <Button onClick={() => setEditing("new")}>Добавить замечание</Button>
      )}
      {writable && editing === "new" && (
        <DefectForm
          item={item}
          busy={busy}
          save={save}
          onDone={() => setEditing("")}
        />
      )}
      {!item.defects.length && !editing && <p>Замечаний пока нет.</p>}
      {item.defects.map((defect) => (
        <article className="handover-entry" key={defect.id}>
          <h3>{defect.title}</h3>
          <p>
            {defectLabels[defect.status]}
            {defect.dueAt && ` · до ${displayTime(defect.dueAt)}`}
          </p>
          {item.history
            .filter(
              (e) =>
                e.type === "handover_defect_created" &&
                e.defectId === defect.id,
            )
            .map((e) => (
              <p key={e.id}>
                Записал · {e.actorName} · {displayTime(e.occurredAt)}
              </p>
            ))}
          {defect.description && <p>{defect.description}</p>}
          {defect.responsibleId && (
            <p>
              Ответственный ·{" "}
              {item.participants.find((p) => p.userId === defect.responsibleId)
                ?.name ??
                overview.team.find((p) => p.id === defect.responsibleId)
                  ?.fullName ??
                "Назначен"}
            </p>
          )}
          {defect.ticketId && (
            <p>
              Заявка ·{" "}
              {defect.ticketNumber ??
                tickets.find((row) => row.id === defect.ticketId)?.number ??
                "Связана"}
            </p>
          )}
          {defect.documents.map((row) => (
            <PinnedDocument key={row.id} pin={row.snapshot} photo />
          ))}
          {writable &&
            (editing === defect.id ? (
              <DefectForm
                item={item}
                defect={defect}
                busy={busy}
                save={save}
                onDone={() => setEditing("")}
              />
            ) : (
              <>
                <div className="ui-actions">
                  {defect.status !== "verified" && (
                    <Button onClick={() => setEditing(defect.id)}>
                      Изменить
                    </Button>
                  )}
                  {canTicket &&
                    !defect.ticketId &&
                    defect.status === "open" && (
                      <Button
                        busy={busy}
                        onClick={() =>
                          void save(`/defects/${defect.id}/ticket`, "POST", {
                            reason: "Создана заявка на устранение замечания",
                          })
                        }
                      >
                        Создать заявку
                      </Button>
                    )}
                </div>
                <form
                  className="handover-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = new FormData(e.currentTarget);
                    void save(`/defects/${defect.id}/transitions`, "POST", {
                      action: field(form, "action"),
                      reason: field(form, "reason"),
                      occurredAt: new Date().toISOString(),
                    });
                  }}
                >
                  <label>
                    Результат
                    <Select name="action" key={defect.status}>
                      {defect.status === "open" && (
                        <option value="resolve">Отметить устранение</option>
                      )}
                      {defect.status === "resolved" && (
                        <option value="verify">Подтвердить устранение</option>
                      )}
                      {defect.status !== "open" && (
                        <option value="reopen">Открыть повторно</option>
                      )}
                    </Select>
                  </label>
                  <label>
                    Комментарий
                    <Input required name="reason" maxLength={4000} />
                  </label>
                  <Button type="submit" busy={busy}>
                    Зафиксировать результат
                  </Button>
                </form>
              </>
            ))}
        </article>
      ))}
    </section>
  );
}
