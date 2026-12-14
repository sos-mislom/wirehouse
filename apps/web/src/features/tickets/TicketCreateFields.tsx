import { CustomTicketFields } from "./CustomTicketFields";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { ticketPriorityOptions } from "../../projectData";
import {ticketSources,ticketSourceLabels} from '../../../../../packages/contracts/src/ticket-sources';
import { Button, IconButton, Input, Select, Textarea } from "../../ui";
import { ActionIcon, Feedback, useResource } from "../business/shared";
import type { TicketType } from "../../../../../packages/contracts/src/ticket-catalog";
import { isNativeApp } from "../../platform/native";
import { cameraAccept, prepareUpload } from "../../platform/photo";
import { readPhotoCapture } from "../../platform/photo-metadata";
import { PhotoSourceSheet } from "../../platform/PhotoSourceSheet";
import { sessionIdentity } from "../../platform/session-identity";
import { FileTransferProgress } from "../../ui/FileTransferProgress";
import "./ticket-create-policy.css";

function localTime(value: string | undefined) {
  if (!value || Number.isNaN(Date.parse(value))) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

/** Ticket title for the list, from the first sentence of a tenant's text. */
export function titleFromDescription(text: string) {
  const line = (text.trim().split(/\n|(?<=[.!?])\s/)[0]?.trim() ?? "").replace(/\.$/, "");
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}
const pad = (n: number) => String(n).padStart(2, "0");
const visitTimes = Array.from({ length: 29 }, (_, i) => `${pad(7 + Math.floor(i / 2))}:${i % 2 ? "30" : "00"}`);
const localDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * Visit window in 24-hour time, independent of the device locale: the
 * native datetime field showed mm/dd/yyyy and AM/PM in the app.
 */
function VisitWindow({
  value,
  required,
  onChange,
}: {
  value: { from: string; to: string } | null;
  required?: boolean;
  onChange: (value: { from: string; to: string } | null) => void;
}) {
  const from = value?.from ? new Date(value.from) : null,
    to = value?.to ? new Date(value.to) : null;
  const day = from ? localDay(from) : "";
  const time = (date: Date | null) => (date ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : "");
  const days = Array.from({ length: 21 }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() + i);
    return date;
  });
  const set = (nextDay: string, start: string, end: string) => {
    if (!nextDay) return onChange(null);
    const at = (hhmm: string) => new Date(`${nextDay}T${hhmm}:00`).toISOString();
    const startAt = start || "09:00";
    // A fresh window is three hours long; later edits keep the chosen end.
    const threeHours = visitTimes[Math.min(visitTimes.indexOf(startAt) + 6, visitTimes.length - 1)];
    const endAt = end && end > startAt ? end : threeHours;
    onChange({ from: at(startAt), to: at(endAt) });
  };
  const fmt = new Intl.DateTimeFormat("ru-RU", { weekday: "short", day: "numeric", month: "long" });
  return (
    <div className="ticket-visit-window">
      <label>
        <span>День{required ? " *" : ""}</span>
        <Select aria-label="День визита" required={required} value={day} onChange={(e) => set(e.target.value, time(from), time(to))}>
          <option value="">{required ? "Выберите день" : "Любой"}</option>
          {days.map((date) => (
            <option key={localDay(date)} value={localDay(date)}>
              {fmt.format(date)}
            </option>
          ))}
        </Select>
      </label>
      <label>
        <span>С</span>
        <Select aria-label="Визит с" disabled={!day} value={time(from)} onChange={(e) => set(day, e.target.value, time(to))}>
          {!day && <option value="">—</option>}
          {visitTimes.slice(0, -1).map((t) => <option key={t} value={t}>{t}</option>)}
        </Select>
      </label>
      <label>
        <span>До</span>
        <Select aria-label="Визит до" disabled={!day} value={time(to)} onChange={(e) => set(day, time(from), e.target.value)}>
          {!day && <option value="">—</option>}
          {visitTimes.filter((t) => t > time(from)).map((t) => <option key={t} value={t}>{t}</option>)}
        </Select>
      </label>
    </div>
  );
}

export function TicketCreateFields({
  showChecklist = false,
}: {
  showChecklist?: boolean;
}) {
  const {
    t,
    ticketUnits,
    ticketForm,
    setTicketForm,
    setError,
    session,
    busyAction,
    operations,
    setTicketPhotoPending,
    ticketUploadProgress,
  } = useWorkspace();
  const dispatcher = ["admin", "manager"].includes(session.user.role);
  const propertyId =
    ticketUnits.find((unit) => unit.id === ticketForm.unitId)?.propertyId ?? "";
  const resource = useResource<{ items: TicketType[] }>(
    session.token,
    `/api/ticket-types?propertyId=${encodeURIComponent(propertyId)}`,
    { items: [] },
  );
  const types = resource.data.items.filter(
    (row) => row.propertyId === propertyId && row.active,
  );
  const tenant = session.user.role === "tenant";
  // Tenants pick a plain problem kind; «Не знаю / другое» is the default and
  // the dispatcher reclassifies. Checklist, service and priority stay staff-side.
  const otherType = types.find((row) => row.baseCategory === "other" && row.isDefault) ?? types.find((row) => row.baseCategory === "other");
  const selectedType =
    types.find((row) => row.id === ticketForm.ticketTypeId) ??
    (tenant ? otherType : undefined) ??
    types.find(
      (row) => row.baseCategory === ticketForm.category && row.isDefault,
    );
  useEffect(() => {
    const defaults =
      selectedType?.fields.filter(
        (field) =>
          field.type === "boolean" &&
          !Object.hasOwn(ticketForm.customFields, field.key),
      ) ?? [];
    if (defaults.length)
      setTicketForm((current) => ({
        ...current,
        customFields: {
          ...Object.fromEntries(defaults.map((field) => [field.key, false])),
          ...current.customFields,
        },
      }));
  }, [selectedType, ticketForm.customFields, setTicketForm]);
  useEffect(() => {
    if (tenant && !ticketForm.ticketTypeId && otherType)
      setTicketForm((current) =>
        current.ticketTypeId ? current : { ...current, ticketTypeId: otherType.id, category: otherType.baseCategory },
      );
  }, [tenant, otherType, ticketForm.ticketTypeId, setTicketForm]);
  const [visitOpen, setVisitOpen] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null),
    cameraInput = useRef<HTMLInputElement>(null);
  const preparing = useRef(false);
  const ownerKey = sessionIdentity(session.token) + "/" + ticketForm.unitId;
  const owner = useRef(ownerKey);
  owner.current = ownerKey;
  useEffect(() => {
    owner.current = ownerKey;
    return () => {
      owner.current = "";
      if (preparing.current) setTicketPhotoPending(false);
    };
  }, [ownerKey, setTicketPhotoPending]);
  const [choosingPhoto, setChoosingPhoto] = useState(false),
    [preparingPhoto, setPreparingPhoto] = useState(false);
  const change = (
    event: ChangeEvent<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >,
  ) => {
    setError("");
    const { name, value } = event.target;
    setTicketForm((current) => ({
      ...current,
      [name]: value,
      ...(tenant && name === "description" ? { title: titleFromDescription(value) } : {}),
      ...(name === "unitId"
        ? {
            ticketTypeId: null,
            customFields: {},
            equipmentId: null,
            serviceId: null,
          }
        : {}),
    }));
  };
  const chooseType = (id: string) => {
    const type = types.find((row) => row.id === id);
    if (type)
      setTicketForm((current) => ({
        ...current,
        ticketTypeId: type.id,
        category: type.baseCategory,
        customFields: {},
      }));
  };
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length || preparing.current) return;
    const startedOwner = owner.current;
    preparing.current = true;
    setPreparingPhoto(true);
    setTicketPhotoPending(true);
    setError("");
    try {
      if (ticketForm.initialPhotos.length + files.length > 5)
        throw new Error("Можно добавить до пяти фотографий");
      const next: typeof ticketForm.initialPhotos = [];
      for (const original of Array.from(files)) {
        const capture = await readPhotoCapture(original),
          file = await prepareUpload(original);
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
          throw new Error("Выберите фотографию JPG, PNG или WebP");
        if (file.size > 12 * 1024 * 1024)
          throw new Error("Фотография больше 12 МБ");
        const contentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () =>
            reject(new Error("Не удалось прочитать фотографию"));
          reader.readAsDataURL(file);
        });
        next.push({
          fileName: file.name,
          mimeType: file.type as "image/jpeg" | "image/png" | "image/webp",
          contentBase64,
          ...capture,
        });
      }
      if (
        [...ticketForm.initialPhotos, ...next].reduce(
          (bytes, photo) =>
            bytes + Math.floor((photo.contentBase64.length * 3) / 4),
          0,
        ) >
        12 * 1024 * 1024
      )
        throw new Error("Общий размер фотографий больше 12 МБ");
      if (owner.current === startedOwner)
        setTicketForm((current) => ({
          ...current,
          initialPhotos: [...current.initialPhotos, ...next],
        }));
    } catch (error) {
      if (owner.current === startedOwner) setError((error as Error).message);
    } finally {
      preparing.current = false;
      setPreparingPhoto(false);
      if (owner.current === startedOwner) setTicketPhotoPending(false);
    }
  };
  const setVisit = (key: "from" | "to", value: string) => {
    setTicketForm((current) => {
      const next = {
        from: current.preferredVisit?.from ?? "",
        to: current.preferredVisit?.to ?? "",
        [key]: value ? new Date(value).toISOString() : "",
      };
      return { ...current, preferredVisit: next.from || next.to ? next : null };
    });
  };
  const requiredVisit = selectedType?.requiredFields.includes("preferredVisit");
  // Said in text under the field, not only by the browser's own bubble.
  const visitOrderError =
    ticketForm.preferredVisit?.from &&
    ticketForm.preferredVisit?.to &&
    Date.parse(ticketForm.preferredVisit.to) <= Date.parse(ticketForm.preferredVisit.from)
      ? "Окончание должно быть позже начала"
      : "";
  const photoBlock = (
    <>
    <div className="ticket-initial-photos">
      <Button
        className="ticket-initial-photo-add"
        variant="secondary"
        type="button"
        disabled={
          preparingPhoto ||
          busyAction === "ticket-create" ||
          ticketForm.initialPhotos.length >= 5
        }
        busy={preparingPhoto}
        onClick={() =>
          isNativeApp
            ? setChoosingPhoto(true)
            : uploadInput.current?.click()
        }
      >
        <ActionIcon name="upload" />
        {ticketForm.initialPhotos.length
          ? "Добавить фотографию"
          : "Добавить фотографии"}
        {selectedType?.requireInitialPhoto ? " *" : ""}
      </Button>
      {ticketForm.initialPhotos.map((photo, index) => (
        <div
          className="ticket-initial-photo"
          key={`${index}-${photo.fileName}`}
        >
          <img
            alt={photo.fileName}
            src={`data:${photo.mimeType};base64,${photo.contentBase64}`}
          />
          <span>{photo.fileName}</span>
          <IconButton
            label={`Удалить ${photo.fileName}`}
            type="button"
            onClick={() =>
              setTicketForm((current) => ({
                ...current,
                initialPhotos: current.initialPhotos.filter(
                  (_, at) => at !== index,
                ),
              }))
            }
          >
            <ActionIcon name="close" />
          </IconButton>
        </div>
      ))}
    </div>
    <input
      ref={uploadInput}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      multiple
      hidden
      onChange={(event) => {
        void addPhotos(event.target.files);
        event.target.value = "";
      }}
    />
    <input
      ref={cameraInput}
      type="file"
      accept={cameraAccept("image/jpeg,image/png,image/webp")}
      capture="environment"
      hidden
      onChange={(event) => {
        void addPhotos(event.target.files);
        event.target.value = "";
      }}
    />
    {choosingPhoto && (
      <PhotoSourceSheet
        onClose={() => setChoosingPhoto(false)}
        onChoose={(source) =>
          source === "camera"
            ? cameraInput.current?.click()
            : uploadInput.current?.click()
        }
      />
    )}
    <FileTransferProgress state={ticketUploadProgress} />
    </>
  );
  const typeRequiredKeys = (["equipmentId", "serviceId"] as const).filter((key) =>
    selectedType?.requiredFields.includes(key),
  );
  if (tenant)
    return (
      <div className="ticket-create-grid ticket-create-grid--tenant">
        <label className="ticket-create-what">
          <span className="required-label">Что случилось?</span>
          <Textarea
            name="description"
            required
            maxLength={10000}
            rows={4}
            placeholder="Например: не горит свет у ворот 3, с утра"
            onChange={change}
            value={ticketForm.description}
          />
        </label>
        {photoBlock}
        {ticketUnits.length > 1 ? (
          <label>
            <span className="required-label">{t.fields.unit}</span>
            <Select name="unitId" required onChange={change} value={ticketForm.unitId}>
              {ticketUnits.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.number} · {unit.propertyName}
                </option>
              ))}
            </Select>
          </label>
        ) : ticketUnits[0] ? (
          <p className="ticket-create-unit">
            Помещение {ticketUnits[0].number} · {ticketUnits[0].propertyName}
          </p>
        ) : null}
        <label>
          <span>Что за проблема</span>
          <Select
            aria-label="Что за проблема"
            required
            value={selectedType?.id ?? ""}
            onChange={(event) => chooseType(event.target.value)}
          >
            {!selectedType && (
              <option value="" disabled>
                {resource.loading ? "Загружаем…" : "Выберите"}
              </option>
            )}
            {otherType && (
              <option value={otherType.id}>
                {/* Keep an administrator's own name for the fallback type. */}
                {otherType.title === "Другое" ? "Не знаю / другое" : otherType.title}
              </option>
            )}
            {types
              .filter((type) => type.id !== otherType?.id)
              .map((type) => (
                <option key={type.id} value={type.id}>
                  {type.title}
                </option>
              ))}
          </Select>
        </label>
        <Feedback error={resource.error} />
        {typeRequiredKeys.map((key) => {
          const rows =
            (key === "equipmentId" ? operations?.equipment : operations?.services)?.filter(
              (row) => row.propertyId === propertyId && row.active !== false,
            ) ?? [];
          return (
            <label key={key}>
              <span className="required-label">{key === "equipmentId" ? "Оборудование" : "Услуга"}</span>
              <Select
                required
                value={ticketForm[key] ?? ""}
                onChange={(event) =>
                  setTicketForm((current) => ({ ...current, [key]: event.target.value || null }))
                }
              >
                <option value="">Не выбрано</option>
                {rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </Select>
            </label>
          );
        })}
        <CustomTicketFields
          definitions={selectedType?.fields ?? []}
          values={ticketForm.customFields}
          onChange={(customFields) => setTicketForm((current) => ({ ...current, customFields }))}
        />
        {requiredVisit || visitOpen || ticketForm.preferredVisit ? (
          <fieldset className="ticket-create-visit-window">
            <legend>Удобное время визита{requiredVisit ? " *" : ""}</legend>
            <VisitWindow
              value={ticketForm.preferredVisit}
              required={requiredVisit}
              onChange={(preferredVisit) => setTicketForm((current) => ({ ...current, preferredVisit }))}
            />
          </fieldset>
        ) : (
          <Button variant="text" className="ticket-create-visit-toggle" onClick={() => setVisitOpen(true)}>
            Указать удобное время визита
          </Button>
        )}
      </div>
    );
  return (
    <div className="ticket-create-grid">
      <label className="ticket-create-title">
        <span className="required-label">{t.fields.title}</span>
        <Input
          name="title"
          required
          maxLength={300}
          onChange={change}
          value={ticketForm.title}
        />
      </label>
      <div className="ticket-create-context">
        {dispatcher && <label><span>Источник обращения</span><Select aria-label='Источник обращения' name='sourceChannel' value={ticketForm.sourceChannel??'web'} onChange={change}>{ticketSources.map(source=><option key={source} value={source}>{ticketSourceLabels[source]}</option>)}</Select></label>}
        <label>
          <span className="required-label">{t.fields.unit}</span>
          <Select
            name="unitId"
            required
            onChange={change}
            value={ticketForm.unitId}
          >
            {ticketUnits.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.number} · {unit.propertyName}
              </option>
            ))}
          </Select>
        </label>
        <div className={dispatcher ? "split-grid" : undefined}>
          <label>
            <span className="required-label">Тип обращения</span>
            <Select
              aria-label="Тип обращения"
              required
              value={selectedType?.id ?? ""}
              onChange={(event) => chooseType(event.target.value)}
            >
              <option value="" disabled>
                {resource.loading ? "Загружаем типы…" : "Выберите тип"}
              </option>
              {types.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.title}
                </option>
              ))}
            </Select>
          </label>
          {dispatcher && <label>
            <span className="required-label">{t.fields.priority}</span>
            <Select
              name="priority"
              required
              onChange={change}
              value={ticketForm.priority}
            >
              {ticketPriorityOptions.map((priority) => (
                <option key={priority} value={priority}>
                  {t.ticketPriorities[priority]}
                </option>
              ))}
            </Select>
          </label>}
        </div>
        <Feedback error={resource.error} />
        {(["equipmentId", "serviceId"] as const).map((key) => {
          const rows =
            (key === "equipmentId"
              ? operations?.equipment
              : operations?.services
            )?.filter(
              (row) =>
                row.propertyId === propertyId &&
                row.active !== false &&
                (key !== "equipmentId" ||
                  (row.servedUnitIds?row.servedUnitIds.includes(ticketForm.unitId):(!row.unitId||row.unitId === ticketForm.unitId))),
            ) ?? [];
          const required = selectedType?.requiredFields.includes(key);
          return rows.length || required ? (
            <label key={key}>
              <span>
                {key === "equipmentId" ? "Оборудование" : "Услуга"}
                {required ? " *" : key === "serviceId" && session.user.role === "tenant" ? " (необязательно)" : ""}
              </span>
              <Select
                required={required}
                value={ticketForm[key] ?? ""}
                onChange={(event) =>
                  setTicketForm((current) => ({
                    ...current,
                    [key]: event.target.value || null,
                  }))
                }
              >
                <option value="">Не выбрано</option>
                {rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </Select>
            </label>
          ) : null;
        })}
        {showChecklist && selectedType?.checklist.length ? (
          <div className="checklist-template-preview">
            <strong>Чек-лист</strong>
            {selectedType.checklist.map((item, index) => (
              <span key={index}>{item}</span>
            ))}
          </div>
        ) : null}
      </div>
      <div className="ticket-create-content">
        <label>
          <span className="required-label">{t.fields.description}</span>
          <Textarea
            name="description"
            required
            maxLength={10000}
            onChange={change}
            rows={3}
            value={ticketForm.description}
          />
        </label>
        <CustomTicketFields
          definitions={selectedType?.fields ?? []}
          values={ticketForm.customFields}
          onChange={(customFields) =>
            setTicketForm((current) => ({ ...current, customFields }))
          }
        />
        <div className="split-grid ticket-create-visit">
          <label>
            <span>Удобное время · с{requiredVisit ? " *" : ""}</span>
            <Input
              type="datetime-local"
              required={requiredVisit || Boolean(ticketForm.preferredVisit?.to)}
              value={localTime(ticketForm.preferredVisit?.from)}
              onChange={(event) => setVisit("from", event.target.value)}
            />
          </label>
          <label>
            <span>До{requiredVisit ? " *" : ""}</span>
            <Input
              type="datetime-local"
              required={
                requiredVisit || Boolean(ticketForm.preferredVisit?.from)
              }
              min={localTime(ticketForm.preferredVisit?.from)}
              value={localTime(ticketForm.preferredVisit?.to)}
              aria-invalid={visitOrderError ? true : undefined}
              aria-describedby={visitOrderError ? "ticket-visit-order" : undefined}
              onChange={(event) => setVisit("to", event.target.value)}
            />
            {visitOrderError && (
              <small id="ticket-visit-order" className="ui-field-error" role="alert">
                {visitOrderError}
              </small>
            )}
          </label>
        </div>
        <label>
          <span>
            Комментарий при создании
            {selectedType?.requiredFields.includes("initialComment")
              ? " *"
              : ""}
          </span>
          <Textarea
            name="initialComment"
            required={selectedType?.requiredFields.includes("initialComment")}
            rows={2}
            maxLength={10000}
            value={ticketForm.initialComment}
            onChange={change}
          />
        </label>
        {photoBlock}
      </div>
    </div>
  );
}
