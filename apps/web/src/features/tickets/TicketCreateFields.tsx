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
  const selectedType =
    types.find((row) => row.id === ticketForm.ticketTypeId) ??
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
  return (
    <div className="ticket-create-grid">
      <label className="ticket-create-title">
        <span>{t.fields.title}</span>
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
          <span>{t.fields.unit}</span>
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
            <span>Тип обращения</span>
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
            <span>{t.fields.priority}</span>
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
          <span>{t.fields.description}</span>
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
              onChange={(event) => setVisit("to", event.target.value)}
            />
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
      </div>
    </div>
  );
}
