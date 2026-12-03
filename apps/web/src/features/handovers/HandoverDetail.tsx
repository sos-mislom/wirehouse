import { useId, useRef, useState } from "react";
import { apiRequest } from "../../api/client";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { useLiveQuery } from "../../realtime/RealtimeContext";
import { Button, Input, Select, Textarea } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import "./handover.css";
import { Feedback } from "../business/shared";
import { HandoverDefects } from "./HandoverDefects";
import {
  DocumentPicker,
  PinnedDocument,
  selectedDocument,
} from "./HandoverDocuments";
import { HandoverPlanForm } from "./HandoverPlanForm";
import {
  displayTime,
  eventLabels,
  field,
  resultLabels,
  statusLabels,
  type Inspection,
  type Save,
} from "./model";

function Checklist({
  item,
  editable,
  busy,
  save,
}: {
  item: Inspection;
  editable: boolean;
  busy: boolean;
  save: Save;
}) {
  const [notice, setNotice] = useState("");
  return (
    <form
      className="handover-form"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const answers = item.checklist
          .map((row) => ({
            id: row.id,
            result: field(form, row.id),
            comment: field(form, row.id + "-comment"),
          }))
          .filter((row) => Boolean(row.result));
        if (!answers.length) {
          setNotice("Выберите результат хотя бы одного пункта.");
          return;
        }
        void save("/checklist", "PUT", {
          answers,
          reason: field(form, "reason"),
        });
      }}
    >
      {item.checklist.map((row) => (
        <fieldset key={row.id}>
          <legend>{row.label}</legend>
          {editable ? (
            <>
              <label>
                Результат
                <Select name={row.id} defaultValue={row.result ?? ""}>
                  <option value="" disabled={Boolean(row.result)}>
                    Не проверено
                  </option>
                  {Object.entries(resultLabels).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                Примечание
                <Textarea
                  rows={2}
                  name={row.id + "-comment"}
                  defaultValue={row.comment}
                  maxLength={4000}
                />
              </label>
            </>
          ) : (
            <p>
              {row.result ? resultLabels[row.result] : "Не проверено"}
              {row.comment && ` · ${row.comment}`}
            </p>
          )}
        </fieldset>
      ))}
      {editable && (
        <>
          <label>
            Основание записи
            <Input required name="reason" maxLength={4000} />
          </label>
          <Feedback error={notice} />
          <Button variant="primary" type="submit" busy={busy}>
            Сохранить чек-лист
          </Button>
        </>
      )}
    </form>
  );
}

function NextStep({
  item,
  busy,
  save,
}: {
  item: Inspection;
  busy: boolean;
  save: Save;
}) {
  const [uploading, setUploading] = useState(false);
  const next = {
    planned: ["inspect", "Завершить осмотр"],
    inspected: ["correct", "Подтвердить готовность"],
    defects: ["correct", "Подтвердить готовность"],
    corrected: ["sign_act", "Зафиксировать подписание акта"],
    act_signed: ["transfer_keys", "Зафиксировать передачу ключей"],
    keys_transferred: null,
  }[item.status];
  if (!next) return null;
  const [action, label] = next;
  const incomplete = item.checklist.some(
    (row) =>
      (row.required && !row.result) ||
      (row.result === "defect" &&
        !item.defects.some((d) => d.checklistItemId === row.id)),
  );
  if ((action === "correct" || action === "inspect") && incomplete)
    return (
      <p>
        Для завершения осмотра заполните обязательные пункты чек-листа и
        зарегистрируйте отмеченные замечания.
      </p>
    );
  if (
    action === "correct" &&
    item.defects.some((row) => row.status !== "verified")
  )
    return <p>Подтвердите устранение замечаний перед передачей.</p>;
  return (
    <form
      className="handover-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (uploading) return;
        const form = new FormData(e.currentTarget),
          reason = field(form, "reason");
        void save("/transitions", "POST", {
          action,
          occurredAt: new Date().toISOString(),
          reason,
          ...(action === "sign_act"
            ? { document: selectedDocument(form) }
            : {}),
          ...(action === "transfer_keys" ? { comment: reason } : {}),
        });
      }}
    >
      {action === "sign_act" && (
        <DocumentPicker item={item} category="act" onBusy={setUploading} />
      )}
      <label>
        {action === "transfer_keys"
          ? "Кому и какие ключи переданы"
          : "Комментарий к решению"}
        <Textarea required name="reason" maxLength={4000} rows={2} />
      </label>
      <Button variant="primary" type="submit" busy={busy || uploading}>
        {label}
      </Button>
    </form>
  );
}

export function HandoverDetail({
  id,
  canWrite,
  onClose,
  onChanged,
}: {
  id: string;
  canWrite: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { session, overview } = useWorkspace();
  const path = `/api/handovers/${encodeURIComponent(id)}`;
  const query = useLiveQuery<{ item: Inspection } | null>(
    session.token,
    path,
    null,
  );
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    lock = useRef(false);
  const [tab, setTab] = useState("summary"),
    [reschedule, setReschedule] = useState(false);
  const prefix = useId(),
    item = query.data?.item;
  const lease = overview.leases.find((row) => row.id === item?.leaseId);
  const save: Save = async (suffix, method, body) => {
    if (!item || lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await apiRequest(path + suffix, {
        token: session.token,
        method,
        body: { ...body, revision: item.revision },
      });
      await query.load();
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const editable =
    canWrite &&
    item?.status !== "act_signed" &&
    item?.status !== "keys_transferred";
  return (
    <SidePanel
      title={item?.title && !query.error ? item.title : "Осмотр помещения"}
      busy={busy}
      onClose={onClose}
    >
      <Feedback error={error || query.error} loading={query.loading && !item} />
      {(error || query.error) && (
        <Button
          disabled={busy}
          onClick={() => {
            setError("");
            void query.load().catch(() => {});
          }}
        >
          Обновить осмотр
        </Button>
      )}
      {item && !query.error && (
        <>
          <p>
            <strong>{statusLabels[item.status]}</strong> · осмотр на{" "}
            {displayTime(item.plannedAt)}
          </p>
          {lease && (
            <p>
              {lease.propertyName} · помещение {lease.unitNumber} · договор{" "}
              {lease.contractNumber}
            </p>
          )}
          <WorkspaceTabs
            idPrefix={prefix}
            label="Осмотр помещения"
            value={tab}
            onChange={setTab}
            items={[
              { id: "summary", label: "Передача" },
              { id: "checklist", label: "Чек-лист" },
              {
                id: "defects",
                label: "Замечания",
                mobileLabel: "Дефекты",
                count: item.defects.length,
              },
              { id: "history", label: "История" },
            ]}
          />
          <section
            role="tabpanel"
            aria-labelledby={`${prefix}-tab-${tab}`}
            id={`${prefix}-panel-${tab}`}
            key={item.revision}
          >
            {tab === "summary" && (
              <div className="business-stack">
                <p>
                  Участники · {item.participants.map((p) => p.name).join(", ")}
                </p>
                {(item.documents ?? []).filter(pin => pin.purpose === "protocol").map(pin => <PinnedDocument key={pin.id} pin={pin.snapshot} />)}
                {canWrite && hasPermission(session.user, "documents.write") && hasPermission(session.user, "documents.read") &&
                  !(item.documents ?? []).some(pin => pin.purpose === "protocol" && pin.snapshot.inspectionRevision === item.revision) &&
                  <Button busy={busy} onClick={() => void save("/protocol", "POST", {})}>Сформировать протокол</Button>}
                {item.signedAt && (
                  <p>
                    Подписание акта · {displayTime(item.signedAt)}
                    <br />
                    {
                      item.history.find((e) => e.type === "handover_sign_act")
                        ?.actorName
                    }
                  </p>
                )}
                {item.actSnapshot && <PinnedDocument pin={item.actSnapshot} />}
                {item.keysTransferredAt && (
                  <p>
                    Ключи переданы · {displayTime(item.keysTransferredAt)}
                    <br />
                    {
                      item.history.find(
                        (e) => e.type === "handover_transfer_keys",
                      )?.actorName
                    }{" "}
                    · {item.keysComment}
                  </p>
                )}
                {editable && item.status === "planned" && (
                  <Button onClick={() => setReschedule(!reschedule)}>
                    {reschedule
                      ? "Отменить редактирование"
                      : "Изменить план осмотра"}
                  </Button>
                )}
                {reschedule && editable && item.status === "planned" ? (
                  <HandoverPlanForm
                    item={item}
                    busy={busy}
                    onSave={async (body) => {
                      const ok = await save("", "PUT", body);
                      if (ok) setReschedule(false);
                      return ok;
                    }}
                  />
                ) : (
                  canWrite && <NextStep item={item} busy={busy} save={save} />
                )}
              </div>
            )}
            {tab === "checklist" && (
              <Checklist
                item={item}
                editable={editable}
                busy={busy}
                save={save}
              />
            )}
            {tab === "defects" && (
              <HandoverDefects
                item={item}
                writable={editable}
                busy={busy}
                save={save}
              />
            )}
            {tab === "history" && (
              <ol className="handover-history">
                {[...item.history].reverse().map((e) => (
                  <li key={e.id}>
                    <strong>
                      {eventLabels[e.type] ?? "Изменение осмотра"}
                    </strong>
                    <span>
                      {displayTime(e.occurredAt)} · {e.actorName}
                    </span>
                    {e.reason !== eventLabels[e.type] && <p>{e.reason}</p>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </SidePanel>
  );
}
