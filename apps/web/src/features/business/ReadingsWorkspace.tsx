import { formatFileSize } from "../../shared/format";
import { DismissibleMessage } from "../../ui";
import { localDay } from "../../shared/calendar";
import { ActionIcon } from "./ActionIcon";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { useSurfaceView } from "../operations/useSurfaceView";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import "./readings-photo.css";
import "../../ui/personal-register.css";
import "./readings-personal.css";
import { ReadingFilters } from "./ReadingFilters";
import { matchesReadingDelivery, readingDeliveryLabels, readingDeliveryStatus, tenantReadingDeliveryLabel } from "./reading-delivery";
import { isRequestCancelled } from "../../api/read-errors";
import { cameraAccept } from "../../platform/photo";
import { PhotoSourceSheet } from "../../platform/PhotoSourceSheet";
import { deliverFile, isNativeApp } from "../../platform/native";
import type {
  ReadingPeriod,
  ReadingSubmission,
} from "../../../../../packages/contracts/src/business-workflows";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest, authenticatedFetch } from "../../api/client";
import { FileTransferProgress, useFileTransfer } from "../../ui/FileTransferProgress";
import { sessionIdentity } from "../../platform/session-identity";
import { meterMeasurementLabel, type MeterMeasurementUnit } from "../../../../../packages/contracts/src/meter-measurements";
import {QUEUED_MESSAGE,onCommandDelivered,tokenOwner} from '../../platform/outbox';
import {
  Button,
  IconButton,
  Checkbox,
  Input,
  Select,
  Textarea,
} from "../../ui";
import {
  Feedback,
  Register,
  date,
  downloadDocument,
  uploadDocument,
  prepareDocumentUpload,
  useResource,
} from "./shared";
const readingUnits = {
  electricity: "кВт·ч",
  water: "м³",
  heating: "Гкал",
} as const;
type ReadingRow = { id: string; meterId: string; status: string; createdAt: string; value: number; previous: number; consumption?: number | null };
const used = (row: ReadingRow) =>
  row.consumption ?? Number((row.value - row.previous).toFixed(3));
const amount = (value: number) =>
  value.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
/** Say what the anomaly is compared with, as the server does: the last
 * accepted consumption of the same meter. */
function anomalyDetail(current: ReadingRow, rows: ReadingRow[], unit: string) {
  const last = rows
    .filter(
      (row) =>
        row.meterId === current.meterId &&
        row.id !== current.id &&
        row.status === "accepted" &&
        row.createdAt < current.createdAt,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const now = used(current);
  const suffix = unit ? ` ${unit}` : "";
  if (!last) return `Расход ${amount(now)}${suffix} заметно отличается от обычного для прибора.`;
  const before = used(last);
  if (before <= 0)
    return `Расход ${amount(now)}${suffix}, в прошлый раз расхода не было.`;
  const change = Math.round(((now - before) / before) * 100);
  return `Расход ${amount(now)}${suffix} — на ${Math.abs(change)} % ${change < 0 ? "меньше" : "больше"}, чем в прошлый раз (${amount(before)}${suffix}).`;
}
const SUBMITTED_NOTICE = "Показание отправлено на проверку";
const reviewLabels = { pending: "На проверке", accepted: "Принято", rejected: "Отклонено" } as const;
const readingEventTime = (value: string) => new Date(value).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
type Meter = {
  id: string;
  propertyId: string;
  unitId: string | null;
  name: string;
  initialValue: number;
  scope: "individual" | "common";
  nativeLastReading?: { period: string; value: number; documentId: string } | null;
  active: boolean;
  responsibleId: string | null;
  integrationStatus?: "local" | "linked" | "pending" | "failed" | "applied";
  registrationId?: string | null;
  sourceId?: string | null;
  resource?: keyof typeof readingUnits;
  measurementUnit?: MeterMeasurementUnit | null;
};
type Data = {
  meters: Meter[];
  periods: ReadingPeriod[];
  submissions: ReadingSubmission[];
  readings: {
    id: string;
    meterId: string;
    period: string;
    value: number;
    consumption: number;
  }[];
  accounts: {
    id: string;
    number: string;
    unitId: string;
    sourceName: string;
    sourceId?: string;
  }[];
};
const readingMonthLabel = (value: string) => {
  if (!/^\d{4}-\d{2}/.test(value)) return "Месяц не выбран";
  const label = new Intl.DateTimeFormat("ru-RU", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  })
    .format(new Date(`${value.slice(0, 7)}-01T00:00:00Z`))
    .replace(/\s*г\.$/, "");
  return label.charAt(0).toUpperCase() + label.slice(1);
};
const monthBounds = (month: string) => {
  if (!/^\d{4}-\d{2}$/.test(month)) return { startsOn: "", endsOn: "" };
  const [year, number] = month.split("-").map(Number);
  return {
    startsOn: `${month}-01`,
    endsOn: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10),
  };
};
export function ReadingPhotoField({ required }: { required: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const allowFileDialog = useRef(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const descriptionId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const choose = (next: File | null) => {
    const failure = next
      ? !["image/jpeg", "image/png", "image/webp"].includes(next.type)
        ? "Выберите фотографию JPG, PNG или WebP."
        : next.size > 12 * 1024 * 1024
          ? "Фотография больше 12 МБ. Выберите файл поменьше."
          : ""
      : "";
    setError(failure);
    input.current?.setCustomValidity(failure);
    setFile(failure ? null : next);
  };
  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    const form = input.current?.form;
    const reset = () => {
      setFile(null);
      setError("");
      input.current?.setCustomValidity("");
    };
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, []);
  return (
    <div className="reading-photo-picker">
      <span>Фотография прибора {required && <small>Обязательно</small>}</span>
      <div className="reading-photo-picker__control">
        <label
          className={`reading-photo-trigger${dragging ? " reading-photo-trigger--dragging" : ""}${error ? " reading-photo-trigger--error" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const next = event.dataTransfer.files[0];
            if (!next || !input.current) return;
            const transfer = new DataTransfer();
            transfer.items.add(next);
            input.current.files = transfer.files;
            choose(next);
            input.current.dispatchEvent(new Event("change", { bubbles: true }));
          }}
        >
          {preview ? (
            <img
              className="reading-photo-preview"
              src={preview}
              alt={`Фотография прибора: ${file?.name ?? ""}`}
            />
          ) : (
            <span className="reading-photo-empty">
              <span className="reading-photo-trigger__icon" aria-hidden="true">
                <ActionIcon name="upload" />
              </span>
              <strong>Загрузить фотографию</strong>
              <span>
                {isNativeApp
                  ? "Снимите фото или выберите файл"
                  : "Выберите файл или перетащите его сюда"}
              </span>
            </span>
          )}
          <Input
            ref={input}
            className="reading-photo-native"
            aria-label="Фотография прибора"
            aria-describedby={descriptionId}
            aria-invalid={error ? true : undefined}
            name="photo"
            type="file"
            required={required}
            accept={cameraAccept("image/jpeg,image/png,image/webp")}
            onClick={(event) => {
              if (isNativeApp && !allowFileDialog.current) {
                event.preventDefault();
                setSourceOpen(true);
              }
            }}
            onChange={(event) => choose(event.currentTarget.files?.[0] ?? null)}
          />
        </label>
        {file && (
          <div className="reading-photo-meta">
            {/* Camera file names are technical; size is what the limit is about. */}
            <span title={file.name}>
              Фото прибора · {formatFileSize(file.size, "ru")}
            </span>
            <div className="reading-photo-actions">
              <IconButton
                label="Убрать фотографию прибора"
                onClick={() => {
                  if (input.current) {
                    input.current.value = "";
                    input.current.dispatchEvent(
                      new Event("change", { bubbles: true }),
                    );
                  }
                  choose(null);
                }}
              >
                <ActionIcon name="close" />
              </IconButton>
            </div>
          </div>
        )}
      </div>
      {isNativeApp && (
        <Input
          ref={camera}
          type="file"
          hidden
          accept={cameraAccept("image/jpeg,image/png,image/webp")}
          capture="environment"
          onChange={(event) => {
            const next = event.currentTarget.files?.[0];
            if (next && input.current) {
              const transfer = new DataTransfer();
              transfer.items.add(next);
              input.current.files = transfer.files;
              choose(next);
            }
            event.currentTarget.value = "";
          }}
        />
      )}
      {sourceOpen && (
        <PhotoSourceSheet
          onClose={() => setSourceOpen(false)}
          onChoose={(source) => {
            if (source === "camera") camera.current?.click();
            else {
              allowFileDialog.current = true;
              input.current?.click();
              allowFileDialog.current = false;
            }
          }}
        />
      )}
      <small
        id={descriptionId}
        className={error ? "reading-photo-error" : "field-hint"}
        role={error ? "alert" : undefined}
      >
        {error || "Цифры счётчика должны быть видны целиком · JPG, PNG или WebP до 12 МБ"}
      </small>
    </div>
  );
}
function StoredReadingPhoto({
  token,
  documentId,
}: {
  token: string;
  documentId: string;
}) {
  const [preview, setPreview] = useState("");
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [deliveryError, setDeliveryError] = useState("");
  const [error, setError] = useState("");
  const [extension, setExtension] = useState("jpg");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let active = true,
      objectUrl = "";
    setPreview("");
    setPhoto(null);
    setDeliveryError("");
    setError("");
    void authenticatedFetch(`/api/documents/${documentId}/file`, token, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
    })
      .then(async (response) => {
        if (
          !response.ok ||
          !response.headers.get("content-type")?.startsWith("image/")
        )
          throw new Error("Не удалось открыть фотографию. Попробуйте ещё раз.");
        const blob = await response.blob();
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setPhoto(blob);
        setPreview(objectUrl);
        setExtension(
          blob.type === "image/png"
            ? "png"
            : blob.type === "image/webp"
              ? "webp"
              : "jpg",
        );
      })
      .catch((failure) => {
        if (active && !controller.signal.aborted)
          setError(
            failure instanceof Error && failure.message.startsWith("Не удалось")
              ? failure.message
              : "Не удалось открыть фотографию. Попробуйте ещё раз.",
          );
      });
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [documentId, token, attempt]);
  return (
    <div className="reading-stored-photo">
      {preview ? (
        <>
          <a
            className="reading-stored-photo__open"
            href={preview}
            target="_blank"
            rel="noopener"
            aria-label="Открыть фотографию прибора в новом окне"
            onClick={(event) => {
              if (!isNativeApp || !photo) return;
              event.preventDefault();
              setDeliveryError("");
              void deliverFile(photo, `Показание.${extension}`, {
                preferPreview: true,
              }).catch(() =>
                setDeliveryError(
                  "Не удалось открыть фотографию. Попробуйте ещё раз.",
                ),
              );
            }}
          >
            <img
              src={preview}
              alt="Фотография прибора, прикреплённая к показанию"
            />
            <span>
              <ActionIcon name="zoomIn" />
              Открыть
            </span>
          </a>
          <div className="reading-stored-photo__actions">
            <IconButton
              label="Скачать фотографию прибора"
              onClick={() => {
                if (!photo) return;
                setDeliveryError("");
                void deliverFile(photo, `Показание.${extension}`).catch(() =>
                  setDeliveryError(
                    "Не удалось сохранить фотографию. Попробуйте ещё раз.",
                  ),
                );
              }}
            >
              <ActionIcon name="download" />
            </IconButton>
          </div>
          {deliveryError && <p role="alert">{deliveryError}</p>}
        </>
      ) : error ? (
        <div className="reading-stored-photo__status">
          <p role="alert">{error}</p>
          <Button onClick={() => retry((value) => value + 1)}>Повторить</Button>
        </div>
      ) : (
        <p className="reading-stored-photo__status field-hint" role="status">
          Открываем фотографию…
        </p>
      )}
    </div>
  );
}
/** The new value with live feedback: previous value, consumption, and a
 * clear error when it is below the previous one, before anything is sent. */
function ReadingValueField({
  previous,
  unit,
  unitId,
  onBelowPrevious,
}: {
  previous: number;
  unit: string;
  unitId: string;
  onBelowPrevious: (below: boolean) => void;
}) {
  const [raw, setRaw] = useState("");
  const hintId = `${unitId}-hint`;
  const value = raw.trim() === "" ? NaN : Number(raw.replace(",", "."));
  const entered = Number.isFinite(value);
  const below = entered && value < previous;
  const number = (n: number) =>
    n.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
  const suffix = unit ? ` ${unit}` : "";
  return (
    <label>
      <span>
        Новое показание
        {unit && (
          <>
            {" "}
            · <span id={unitId}>{unit}</span>
          </>
        )}
      </span>
      <Input
        aria-label="Новое показание"
        aria-describedby={unit ? `${unitId} ${hintId}` : hintId}
        aria-invalid={below || undefined}
        name="value"
        type="number"
        min={previous}
        required
        step="any"
        inputMode="decimal"
        value={raw}
        onChange={(event) => {
          setRaw(event.target.value);
          const next = Number(event.target.value.replace(",", "."));
          onBelowPrevious(event.target.value.trim() !== "" && Number.isFinite(next) && next < previous);
        }}
      />
      <small
        id={hintId}
        className={below ? "reading-photo-error" : "field-hint"}
        role={below ? "alert" : undefined}
      >
        {below
          ? `Меньше предыдущего показания (${number(previous)}${suffix}). Проверьте цифры на приборе.`
          : entered
            ? `Предыдущее ${number(previous)}${suffix} · расход ${number(Number((value - previous).toFixed(3)))}${suffix}`
            : `Предыдущее ${number(previous)}${suffix}`}
      </small>
    </label>
  );
}

export function ReadingsWorkspace({
  workerId,
  initialMeterId = "",
  onCreateMeter,
}: {
  workerId?: string;
  initialMeterId?: string;
  onCreateMeter?: () => void;
}) {
  const {
      session,
      overview,
      refreshWorkspace,
      readingNotification,
      setReadingNotification,
    } = useWorkspace(),
    { token, user } = session;
  const resource = useResource<Data>(token, "/api/readings", {
    meters: [],
    periods: [],
    submissions: [],
    readings: [],
    accounts: [],
  });
  const readingUnitId = useId();
  const reviewFormId = useId();
  const [selected, setSelected] = useState(""),
    [meterId, setMeterId] = useState(initialMeterId),
    [periodId, setPeriodId] = useState(""),
    [readingMonth, setReadingMonth] = useState(() =>
      localDay().slice(0, 7),
    ),
    [periodMonth, setPeriodMonth] = useState(() =>
      localDay().slice(0, 7),
    ),
    [periodDates, setPeriodDates] = useState(() =>
      monthBounds(localDay().slice(0, 7)),
    ),
    [reviewAccepted, setReviewAccepted] = useState<boolean | null>(null),
    [status, setStatus] = useState(""),
    [delivery, setDelivery] = useState("");
  const canSubmit = hasPermission(user, "readings.submit");
  const canManagePeriods =
    hasPermission(user, "meters.write") && user.role !== "worker";
  const showPeriods =
    canManagePeriods || hasPermission(user, "readings.review");
  const [storedView, setView] = useSurfaceView(
    `wirehouse.view.readings:${user.id}:${workerId ?? "workspace"}`,
    "submissions",
    ["submissions", "periods"] as const,
  );
  const view =
    storedView === "periods" && showPeriods ? "periods" : "submissions";
  const [panel, setPanel] = useState<"send" | "period" | null>(
    initialMeterId && canSubmit ? "send" : null,
  );
  const [dirty, setDirty] = useState(false),
    [reviewDirty, setReviewDirty] = useState(false),
    [photoEditing, setPhotoEditing] = useState(false),
    [photoDirty, setPhotoDirty] = useState(false);
  const transfer = useFileTransfer(`${sessionIdentity(token)}/reading/${panel ?? selected}/${photoEditing}`);
  const queuedPhoto=useRef<{owner:string;path:string;body:string;form:HTMLFormElement;input:HTMLInputElement;file:File;reason:string}|null>(null);
  const currentPhotoOwner=useRef(tokenOwner(token));currentPhotoOwner.current=tokenOwner(token);
  useEffect(()=>{queuedPhoto.current=null;return onCommandDelivered(({entry,result})=>{
    const queued=queuedPhoto.current;
    if(!queued||entry.owner!==queued.owner||entry.owner!==currentPhotoOwner.current||entry.method!=='PUT'||entry.path!==queued.path||!result?.item?.id||queued.path!==`/api/readings/submissions/${result.item.id}/photo`||JSON.stringify({...entry.body as object,updatedAt:undefined})!==queued.body)return;
    queuedPhoto.current=null;
    if(!queued.form.isConnected)return;
    if(queued.input.files?.[0]!==queued.file||String(new FormData(queued.form).get('reason'))!==queued.reason){
      resource.setNotice('Предыдущий вариант сохранён. Новые изменения ещё не отправлены.');return;
    }
    queued.form.reset();setPhotoEditing(false);setPhotoDirty(false);resource.setNotice('Фотография уточнена');
  });},[user.id]);
  useEffect(() => {
    if (!readingNotification) return;
    setSelected(readingNotification.id);
    setView("submissions");
    setStatus("");
    setPanel(null);
    resource.setError("");
    void resource.load().catch((error: unknown) => {
      if (!isRequestCancelled(error))
        resource.setError(
          error instanceof Error
            ? error.message
            : "Не удалось загрузить показание.",
        );
    });
    setReadingNotification(null);
  }, [readingNotification?.requestId]);
  useEffect(() => {
    queuedPhoto.current=null;
    setReviewAccepted(null);
    setReviewDirty(false);
    setPhotoEditing(false);
    setPhotoDirty(false);
  }, [selected]);
  useEffect(() => {
    if (initialMeterId) {
      setMeterId(initialMeterId);
      setPeriodId("");
      setReadingMonth(localDay().slice(0, 7));
      setDirty(false);
      if (canSubmit) setPanel("send");
    }
  }, [initialMeterId]);
  const { data } = resource,
    meter = data.meters.find((m) => m.id === meterId),
    period = data.periods.find(
      (p) =>
        p.id === periodId &&
        p.startsOn.slice(0, 7) === readingMonth &&
        p.propertyId === meter?.propertyId,
    ),
    current = data.submissions.find((s) => s.id === selected),
    today = localDay();
  const meters = data.meters.filter(
    (m) => m.active && (!workerId || m.responsibleId === workerId),
  );
  const siteLatest = meter
    ? data.readings
        .filter((r) => r.meterId === meter.id)
        .sort((a, b) => b.period.localeCompare(a.period))[0]
    : null;
  const nativeLatest = meter?.nativeLastReading;
  const latest = nativeLatest && (!siteLatest || nativeLatest.period > siteLatest.period) ? nativeLatest : siteLatest;
  const sourceConflict = Boolean(nativeLatest && siteLatest && nativeLatest.period === siteLatest.period && nativeLatest.value !== siteLatest.value);
  const availablePeriods = data.periods.filter(
    (p) =>
      p.propertyId === meter?.propertyId &&
      p.startsOn.slice(0, 7) === readingMonth &&
      p.startsOn <= today &&
      p.endsOn >= today,
  );
  useEffect(() => {
    setPeriodId((currentId) =>
      availablePeriods.some((p) => p.id === currentId)
        ? currentId
        : availablePeriods.length === 1
          ? availablePeriods[0].id
          : "",
    );
  }, [meterId, readingMonth, data.periods, today]);
  const existingSubmission = meter
    ? data.submissions.find(
        (row) =>
          row.meterId === meter.id &&
          row.status !== "rejected" &&
          (row.periodId === periodId ||
            (row.status === "accepted" &&
              data.periods
                .find((p) => p.id === row.periodId)
                ?.startsOn.slice(0, 7) === readingMonth)),
      )
    : undefined;
  const monthAlreadyAccepted = Boolean(
    readingMonth && latest && latest.period >= readingMonth,
  );
  const [valueBelowPrevious, setValueBelowPrevious] = useState(false);
  const sendBlocked = Boolean(existingSubmission || monthAlreadyAccepted || sourceConflict);
  const accountRequired = meter?.scope !== "common" && (user.role === "tenant" || Boolean(meter?.sourceId));
  const measurementUnit = meter?.resource ? readingUnits[meter.resource] : "";
  const availableAccounts = data.accounts.filter(
    (account) =>
      account.unitId === meter?.unitId &&
      (!meter?.sourceId || account.sourceId === meter.sourceId),
  );
  const corrections = [...(current?.photoCorrections ?? [])].sort((a, b) =>
    a.correctedAt.localeCompare(b.correctedAt),
  );
  const lastCorrection = corrections.at(-1);
  const canCorrectPhoto =
    ["admin", "manager"].includes(user.role) &&
    hasPermission(user, "readings.review");
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!meter || !period || sendBlocked) {
      resource.setError(
        sendBlocked
          ? "За этот месяц показание уже передано. Откройте его в списке."
          : "Выберите прибор и открытый месяц ввода.",
      );
      return;
    }
    const form = e.currentTarget,
      v = new FormData(form);
    void resource
      .run(async () => {
        const file = v.get("photo");
        const reading = {
            meterId,
            periodId,
            accountId: v.get("accountId") || null,
            value: Number(v.get("value")),
        };
        try {
          if (file instanceof File && file.size)
            await transfer.track(async (onUploadProgress) => apiRequest(
              "/api/readings/submissions/with-photo", {
                token, method: "POST", onUploadProgress,
                body: { ...reading, photo: await prepareDocumentUpload(file) },
              }));
          else await apiRequest("/api/readings/submissions", {
            token, method: "POST", body: { ...reading, photoDocumentId: null },
          });
        } catch (error) {
          if ((error as { code?: string }).code === "QUEUED_OFFLINE") {
            form.reset(); setDirty(false); setPanel(null);
          }
          throw error;
        }
        form.reset();
      }, SUBMITTED_NOTICE)
      .then((saved) => {
        if (saved) {
          setDirty(false);
          setPanel(null);
        }
      });
  };
  const submitAction = canSubmit ? (
    <Button
      className="readings-submit-trigger"
      variant="primary"
      onClick={() => {
        resource.setError("");
        setDirty(false);
        setPanel("send");
      }}
    >
      <ActionIcon name="upload" />
      Прикрепить показания
    </Button>
  ) : null;
  return (
    <section
      className={`business-stack readings-workspace${user.role === "tenant" ? " readings-workspace--tenant personal-register" : ""}`}
    >
      <Feedback {...resource} />
      {view !== "submissions" && submitAction}
      {showPeriods && (
        <WorkspaceTabs
          idPrefix="readings-view"
          label="Работа с показаниями"
          value={view}
          onChange={(id) => setView(id as typeof view)}
          items={[
            { id: "submissions", label: "Переданные" },
            { id: "periods", label: "Периоды ввода" },
          ]}
        />
      )}
      <div
        role="tabpanel"
        id={`readings-view-panel-${view}`}
        aria-labelledby={showPeriods ? `readings-view-tab-${view}` : undefined}
        className="workspace-pane"
      >
        {view === "submissions" && (
          <>
            <Register
              title="Показания"
              empty={canSubmit
                ? "Показаний пока нет. Нажмите «Прикрепить показания», чтобы передать первое."
                : "Показаний пока нет. Они появятся, когда арендаторы или исполнители передадут их в открытом периоде."}
              toolbarAction={submitAction}
              exportOptions={{token,kind:'readings',filters:{status,delivery,...(workerId?{workerId}: {})}}}
              filtersActive={Boolean(status || delivery)}
              action={
                onCreateMeter && canManagePeriods ? (
                  <div className="readings-actions">
                    {onCreateMeter && canManagePeriods && (
                      <IconButton
                        label="Добавить прибор"
                        onClick={onCreateMeter}
                      >
                        <ActionIcon name="plus" />
                      </IconButton>
                    )}
                  </div>
                ) : undefined
              }
              rows={data.submissions.filter(
                (s) =>
                  (!status || s.status === status) &&
                  matchesReadingDelivery(s, delivery) &&
                  (!workerId || meters.some((m) => m.id === s.meterId)),
              ).sort((a, b) => b.createdAt.localeCompare(a.createdAt))}
              selectedId={selected}
              onSelect={(s) => setSelected(s.id)}
              searchText={(s) =>
                `${data.meters.find((m) => m.id === s.meterId)?.name} ${data.periods.find((p) => p.id === s.periodId)?.name} ${readingMonthLabel(data.periods.find((p) => p.id === s.periodId)?.startsOn ?? "")}`
              }
              columns={[
                {
                  key: "meter",
                  label: "Прибор / период",
                  render: (s) => (
                    <>
                      {data.meters.find((m) => m.id === s.meterId)?.name}
                      <small>
                        {readingMonthLabel(
                          data.periods.find((p) => p.id === s.periodId)
                            ?.startsOn ?? "",
                        )}
                      </small>
                    </>
                  ),
                },
                {
                  key: "value",
                  label: "Показание",
                  render: (s) => (
                    <>
                      {s.previous.toLocaleString("ru-RU", {
                        maximumFractionDigits: 3,
                      })}{" "}
                      →{" "}
                      {s.value.toLocaleString("ru-RU", {
                        maximumFractionDigits: 3,
                      })}
                      <small>
                        Расход:{" "}
                        {(s.consumption??s.value - s.previous).toLocaleString("ru-RU", {
                          maximumFractionDigits: 3,
                        })}
                      </small>
                    </>
                  ),
                },
                {
                  key: "status",
                  label: "Проверка",
                  render: (s) => (
                    <>
                      {reviewLabels[s.status]}
                      {s.anomaly && <small>Отклонение расхода</small>}
                    </>
                  ),
                },
                ...(user.role === "tenant" ? [] : [{
                  key: "delivery",
                  label: "Передача в 1С",
                  optional: true,
                  render: (s: (typeof data.submissions)[number]) => <span className="reading-delivery" data-state={readingDeliveryStatus(s)}>{readingDeliveryLabels[readingDeliveryStatus(s)]}</span>,
                }]),
                {
                  key: "date",
                  label: "Отправлено",
                  render: (s) => date(s.createdAt),
                  optional: true,
                },
              ]}
              filters={
                <div className="readings-status-control" data-active={status || delivery ? true : undefined}>
                <ReadingFilters
                  showDelivery={user.role !== "tenant"}
                  status={status}
                  delivery={delivery}
                  onChange={selection => { setStatus(selection.status); setDelivery(selection.delivery); }}
                />
                </div>
              }
            />
          </>
        )}
        {view === "periods" && showPeriods && (
          <Register
            title="Периоды ввода"
            rows={data.periods}
            searchText={(p) =>
              `${readingMonthLabel(p.startsOn)} ${p.name} ${overview.properties.find((v) => v.id === p.propertyId)?.name ?? ""}`
            }
            action={
              canManagePeriods ? (
                <IconButton
                  label="Открыть период ввода"
                  variant="primary"
                  onClick={() => {
                    resource.setError("");
                    setDirty(false);
                    setPanel("period");
                  }}
                >
                  <ActionIcon name="plus" />
                </IconButton>
              ) : undefined
            }
            columns={[
              {
                key: "name",
                label: "Месяц",
                render: (p) => <strong>{readingMonthLabel(p.startsOn)}</strong>,
              },
              {
                key: "property",
                label: "Объект",
                render: (p) =>
                  overview.properties.find((v) => v.id === p.propertyId)
                    ?.name ?? "—",
              },
              {
                key: "dates",
                label: "Период",
                render: (p) => `${date(p.startsOn)} — ${date(p.endsOn)}`,
              },
              {
                key: "photo",
                label: "Фотография",
                render: (p) =>
                  p.photoRequired ? "Обязательна" : "Необязательна",
              },
              {
                key: "threshold",
                label: "Порог расхода",
                render: (p) => `${p.thresholdPercent}%`,
              },
            ]}
          />
        )}
      </div>
      {selected && !current && !panel && (
        <SidePanel title="Показание" onClose={() => setSelected("")}>
          {resource.loading ? (
            <p role="status">Открываем показание…</p>
          ) : (
            <p role="alert">
              {resource.error ||
                "Показание недоступно. Возможно, изменились ваши права доступа."}
            </p>
          )}
        </SidePanel>
      )}
      {current && !panel && (
        <SidePanel
          title={
            data.meters.find((m) => m.id === current.meterId)?.name ??
            "Показание"
          }
          description={readingMonthLabel(
            data.periods.find((p) => p.id === current.periodId)?.startsOn ?? "",
          )+(resource.notice===QUEUED_MESSAGE&&queuedPhoto.current?.path===`/api/readings/submissions/${current.id}/photo`?' · Ожидает связи':'')}
          onClose={() => setSelected("")}
          busy={resource.busy}
          dirty={reviewDirty || photoDirty}
          footer={current.status === "pending" && !photoEditing && hasPermission(user, "readings.review") ? (
            <Button variant="primary" type="submit" form={reviewFormId} busy={resource.busy}>
              Сохранить решение
            </Button>
          ) : undefined}
        >
          <Feedback
            error={resource.error}
            notice={current.status !== "pending" && resource.notice === SUBMITTED_NOTICE ? "" : resource.notice}
          />
          {resource.notice === QUEUED_MESSAGE && <DismissibleMessage message="Сохранено на телефоне. Отправится при подключении." className="notice" role="status" />}
          {current.status === "rejected" && (
            <div className="notice notice--error reading-rejected" role="status">
              <strong>Показание отклонено</strong>
              {current.reason && <p>Решение: {current.reason}</p>}
              {canSubmit && (
                <Button
                  variant="primary"
                  onClick={() => {
                    const startsOn = data.periods.find((p) => p.id === current.periodId)?.startsOn;
                    resource.setError("");
                    resource.setNotice("");
                    setMeterId(current.meterId);
                    if (startsOn) setReadingMonth(startsOn.slice(0, 7));
                    setDirty(false);
                    setSelected("");
                    setPanel("send");
                  }}
                >
                  Передать заново
                </Button>
              )}
            </div>
          )}
          <dl className="business-stats">
            <div>
              <dt>Единица измерения</dt>
              <dd>{((label) => user.role === "tenant" ? label.replace(/ в 1С$/, "") : label)(meterMeasurementLabel(data.meters.find(m => m.id === current.meterId)?.measurementUnit))}</dd>
            </div>
            <div>
              <dt>Предыдущее</dt>
              <dd>{amount(current.previous)}</dd>
            </div>
            <div>
              <dt>Новое</dt>
              <dd>{amount(current.value)}</dd>
            </div>
            <div>
              <dt>Расход</dt>
              <dd>{amount(used(current))}</dd>
            </div>
          </dl>
          <ol className="reading-status-events" aria-label="Статусы показания">
            <li>
              <span>Отправлено</span>
              <time dateTime={current.createdAt}>{readingEventTime(current.createdAt)}</time>
            </li>
            {current.status !== "pending" && <li><span>На проверке</span><time dateTime={current.createdAt}>{readingEventTime(current.createdAt)}</time></li>}
            <li>
              <span>{reviewLabels[current.status]}</span>
              {current.status !== "pending" && current.reviewedAt && <time dateTime={current.reviewedAt}>{readingEventTime(current.reviewedAt)}</time>}
            </li>
            {current.status === "accepted" && current.sourceId && (user.role !== "tenant" || tenantReadingDeliveryLabel(readingDeliveryStatus(current))) && (
              <li>
                <span className="reading-delivery" data-state={readingDeliveryStatus(current)}>{user.role === "tenant" ? tenantReadingDeliveryLabel(readingDeliveryStatus(current)) : readingDeliveryLabels[readingDeliveryStatus(current)]}</span>
                {readingDeliveryStatus(current) === "transferred" && current.accountingTransferredAt && <time dateTime={current.accountingTransferredAt}>{readingEventTime(current.accountingTransferredAt)}</time>}
              </li>
            )}
          </ol>
          {readingDeliveryStatus(current) === "failed" && hasPermission(user, "readings.review") && current.accountingError?.message && (
            <p className="notice notice--error" aria-label="Причина отказа 1С">{current.accountingError.message}</p>
          )}
          {current.anomaly && (
            <p className="notice">
              Отклонение расхода.{" "}
              {anomalyDetail(current, data.submissions, ((m) => (m?.resource ? readingUnits[m.resource] : ""))(data.meters.find((m) => m.id === current.meterId)))}{" "}
              {current.status === "pending"
                ? "Решение требует обоснования проверяющего."
                : current.status === "accepted"
                  ? "Показание принято."
                  : "Показание отклонено."}
            </p>
          )}
          <section
            className="reading-photo-record"
            aria-label="Фотография показания"
          >
            <div className="reading-photo-record__head">
              <h3>Фотография прибора</h3>
              {canCorrectPhoto && !photoEditing && (
                <IconButton
                  disabled={resource.busy}
                  label={
                    current.photoDocumentId
                      ? "Уточнить фотографию"
                      : "Добавить фотографию"
                  }
                  onClick={() => {
                    setPhotoEditing(true);
                    setPhotoDirty(false);
                    resource.setError("");
                  }}
                >
                  <ActionIcon name="upload" />
                </IconButton>
              )}
            </div>
            {lastCorrection && (
              <div className="reading-photo-correction-note">
                <strong>Фотография уточнена</strong>
                <p>{lastCorrection.reason}</p>
                <small>
                  {new Date(lastCorrection.correctedAt).toLocaleString(
                    "ru-RU",
                    { dateStyle: "medium", timeStyle: "short" },
                  )}{" "}
                  · {lastCorrection.actorName || "Сотрудник"}
                </small>
              </div>
            )}
            {photoEditing ? (
              <form
                className="form-grid"
                onChange={() => setPhotoDirty(true)}
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = event.currentTarget,
                    values = new FormData(form),
                    file = values.get("photo");
                  if (!(file instanceof File) || !file.size) return;
                  void resource
                    .run(async () => {
                      const upload = await prepareDocumentUpload(file);
                      const path=`/api/readings/submissions/${current.id}/photo`,body={
                        updatedAt:current.updatedAt,
                        photo:{fileName:upload.fileName,mimeType:upload.mimeType,contentBase64:upload.contentBase64,capturedAt:upload.capturedAt,captureLocalTime:upload.captureLocalTime},
                        reason:values.get('reason'),
                      },input=form.querySelector<HTMLInputElement>('input[name="photo"]');
                      if(input?.files?.[0])queuedPhoto.current={owner:tokenOwner(token),path,body:JSON.stringify({...body,updatedAt:undefined}),form,input,file:input.files[0],reason:String(values.get('reason'))};
                      try{await transfer.track((progress) => apiRequest(
                        path,
                        {
                          token,
                          method: "PUT",
                          onUploadProgress: progress,
                          body,
                        },
                      ));}catch(error){if((error as {code?:string}).code!=='QUEUED_OFFLINE')queuedPhoto.current=null;throw error;}
                      queuedPhoto.current=null;
                      form.reset();
                    }, "Фотография уточнена")
                    .then((saved) => {
                      if (saved) {
                        setPhotoEditing(false);
                        setPhotoDirty(false);
                      }
                    });
                }}
              >
                <ReadingPhotoField required />
                <FileTransferProgress state={transfer.state} />
                <label className="reading-photo-reason">
                  Причина замены
                  <Textarea
                    name="reason"
                    required
                    maxLength={10000}
                    placeholder="Чем новая фотография уточняет показание"
                  />
                </label>
                <div className="reading-submit-actions reading-photo-save-actions">
                  <Button variant="primary" type="submit" busy={resource.busy}>
                    Сохранить фотографию
                  </Button>
                  <Button
                    disabled={resource.busy}
                    onClick={() => {
                      setPhotoEditing(false);
                      setPhotoDirty(false);
                    }}
                  >
                    Отмена
                  </Button>
                </div>
              </form>
            ) : current.photoDocumentId ? (
              <StoredReadingPhoto
                token={token}
                documentId={current.photoDocumentId}
              />
            ) : (
              <p className="field-hint">Фотография не прикреплена.</p>
            )}
            {corrections.length > 0 && (
              <div className="reading-photo-history">
                <h4>История фотографий</h4>
                <ul>
                  {corrections.map((correction) => (
                    <li key={correction.id}>
                      <div>
                        <strong>
                          {new Date(correction.correctedAt).toLocaleString(
                            "ru-RU",
                            { dateStyle: "medium", timeStyle: "short" },
                          )}{" "}
                          · {correction.actorName || "Сотрудник"}
                        </strong>
                        {correction.id !== lastCorrection?.id && (
                          <p>{correction.reason}</p>
                        )}
                        <small>
                          {correction.previousPhotoDocumentId
                            ? "Предыдущая фотография сохранена"
                            : "Фотография добавлена"}
                        </small>
                      </div>
                      {correction.previousPhotoDocumentId && (
                        <IconButton
                          label={`Открыть фотографию до уточнения от ${date(correction.correctedAt)}`}
                          onClick={() =>
                            void downloadDocument(
                              token,
                              correction.previousPhotoDocumentId!,
                              "Предыдущее показание.jpg",
                            ).catch(() => resource.setError("Не удалось открыть фотографию. Попробуйте ещё раз."))
                          }
                        >
                          <ActionIcon name="zoomIn" />
                        </IconButton>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
          {current.reason && current.status !== "rejected" && <p>Решение: {current.reason}</p>}
          {current.status === "pending" &&
            !photoEditing &&
            hasPermission(user, "readings.review") && (
              <form
                id={reviewFormId}
                key={current.id}
                className="form-grid"
                onChange={() => setReviewDirty(true)}
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = new FormData(e.currentTarget);
                  void resource
                    .run(async () => {
                      await apiRequest(
                        `/api/readings/submissions/${current.id}/review`,
                        {
                          token,
                          method: "POST",
                          body: {
                            updatedAt: current.updatedAt,
                            accepted: reviewAccepted,
                            reason: v.get("reason"),
                          },
                        },
                      );
                      await refreshWorkspace();
                    }, "Решение сохранено")
                    .then((saved) => {
                      if (saved) setReviewDirty(false);
                    });
                }}
              >
                <label>
                  Решение по показанию
                  <Select
                    name="accepted"
                    aria-label="Решение по показанию"
                    required
                    value={reviewAccepted === null ? "" : String(reviewAccepted)}
                    onChange={(e) =>
                      setReviewAccepted(e.target.value === "" ? null : e.target.value === "true")
                    }
                  >
                    {/* No preselected decision: an unnoticed default accepted anomalies into accounting. */}
                    <option value="">Выберите решение</option>
                    <option value="true">Принять</option>
                    <option value="false">
                      Отклонить и запросить повторный ввод
                    </option>
                  </Select>
                </label>
                <label>
                  Обоснование
                  <Textarea
                    name="reason"
                    required={current.anomaly || reviewAccepted === false}
                    maxLength={10000}
                  />
                </label>
              </form>
            )}
        </SidePanel>
      )}
      {canManagePeriods && panel === "period" && (
        <SidePanel
          title="Открыть период ввода"
          onClose={() => setPanel(null)}
          busy={resource.busy}
          dirty={dirty}
        >
          <Feedback error={resource.error} loading={resource.loading} />
          <form
            className="form-grid"
            onChange={() => setDirty(true)}
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                v = new FormData(form);
              void resource
                .run(async () => {
                  await apiRequest("/api/readings/periods", {
                    token,
                    method: "POST",
                    body: {
                      propertyId: v.get("propertyId"),
                      name: v.get("name"),
                      startsOn: v.get("startsOn"),
                      endsOn: v.get("endsOn"),
                      photoRequired: v.get("photoRequired") === "on",
                      thresholdPercent: Number(v.get("thresholdPercent")),
                    },
                  });
                  form.reset();
                }, "Период ввода открыт")
                .then((saved) => {
                  if (saved) {
                    setDirty(false);
                    setPanel(null);
                  }
                });
            }}
          >
            <label>
              Объект
              <Select name="propertyId" aria-label="Объект" required>
                <option value="">Выберите</option>
                {overview.properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Месяц
              <Input
                aria-label="Месяц периода"
                type="month"
                required
                value={periodMonth}
                onChange={(event) => {
                  setPeriodMonth(event.target.value);
                  setPeriodDates(monthBounds(event.target.value));
                }}
              />
              <Input
                name="name"
                type="hidden"
                value={readingMonthLabel(periodMonth)}
              />
            </label>
            <label>
              Начало приёма
              <Input
                name="startsOn"
                type="date"
                required
                min={monthBounds(periodMonth).startsOn}
                max={monthBounds(periodMonth).endsOn}
                value={periodDates.startsOn}
                onChange={(event) =>
                  setPeriodDates((dates) => ({
                    ...dates,
                    startsOn: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Окончание приёма
              <Input
                name="endsOn"
                type="date"
                required
                min={periodDates.startsOn || monthBounds(periodMonth).startsOn}
                max={monthBounds(periodMonth).endsOn}
                value={periodDates.endsOn}
                onChange={(event) =>
                  setPeriodDates((dates) => ({
                    ...dates,
                    endsOn: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Порог изменения расхода, %
              <Input
                name="thresholdPercent"
                type="number"
                min="1"
                max="10000"
                defaultValue="50"
                required
              />
            </label>
            <Checkbox name="photoRequired" defaultChecked>
              Обязательная фотография
            </Checkbox>
            <Button variant="primary" type="submit" busy={resource.busy}>
              Открыть период
            </Button>
          </form>
        </SidePanel>
      )}
      {canSubmit && panel === "send" && (
        <SidePanel
          title="Передать показание"
          onClose={() => setPanel(null)}
          busy={resource.busy}
          dirty={dirty}
        >
          <Feedback error={resource.error} loading={resource.loading} />
          <form
            className="form-grid reading-submit-form"
            onSubmit={send}
            onChange={() => setDirty(true)}
          >
            <label>
              Прибор
              <Select
                aria-label="Прибор"
                required
                value={meterId}
                onChange={(e) => {
                  setMeterId(e.target.value);
                  setPeriodId("");
                }}
              >
                <option value="">Выберите прибор</option>
                {meters.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ·{" "}
                    {overview.units.find((u) => u.id === m.unitId)?.number ??
                      "Общий"}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Месяц показания
              <Input
                aria-label="Месяц показания"
                name="readingMonth"
                type="month"
                required
                value={readingMonth}
                disabled={!meter}
                onChange={(event) => setReadingMonth(event.target.value)}
              />
              {period && (
                <small className="field-hint">
                  Приём до {date(period.endsOn)}
                </small>
              )}
            </label>
            <Input name="periodId" type="hidden" value={periodId} />
            {availablePeriods.length > 1 && (
              <label>
                Даты приёма
                <Select
                  aria-label="Даты приёма"
                  required
                  value={periodId}
                  onChange={(event) => setPeriodId(event.target.value)}
                >
                  <option value="">Выберите даты</option>
                  {availablePeriods.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {date(candidate.startsOn)} — {date(candidate.endsOn)}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {meter && availablePeriods.length === 0 && (
              <p className="field-hint">
                {readingMonth
                  ? `На ${readingMonthLabel(readingMonth).toLocaleLowerCase("ru-RU")} нет открытого периода ввода. Его открывает управляющий.`
                  : "Выберите месяц показания."}
              </p>
            )}
            {meter && sendBlocked && (
              <div className="reading-existing" role="status">
                <div>
                  <strong>
                    {sourceConflict ? "Показания сайта и 1С отличаются" : existingSubmission?.status === "pending"
                      ? "Показание уже на проверке"
                      : "Показание за этот месяц уже принято"}
                  </strong>
                  <p>
                    {sourceConflict ? "Проверяющему нужно сверить последнее подтверждённое значение прибора." : existingSubmission
                      ? `${existingSubmission.previous} → ${existingSubmission.value}. Повторно отправлять его не нужно.`
                      : "Выберите другой прибор или следующий открытый месяц."}
                  </p>
                </div>
                {existingSubmission && (
                  <Button
                    variant="text"
                    onClick={() => {
                      setSelected(existingSubmission.id);
                      setDirty(false);
                      setPanel(null);
                    }}
                  >
                    Открыть показание
                  </Button>
                )}
              </div>
            )}
            {meter && !sendBlocked && (
              <Fragment key={meter.id}>
                {meter.integrationStatus === "pending" && (
                  <p className="field-hint">
                    Прибор регистрируется в 1С. Показание можно отправить
                    сейчас; его примут после подтверждения
                    регистрации.
                  </p>
                )}
                {meter.integrationStatus === "failed" && (
                  <p className="notice notice--error reading-submit-alert">
                    Регистрацию прибора в 1С нужно проверить. Обратитесь к
                    администратору.
                  </p>
                )}
                {(period?.photoRequired || (nativeLatest && latest === nativeLatest)) && (
                  <p className="field-hint">
                    {[
                      period?.photoRequired ? "Фотография обязательна." : "",
                      nativeLatest && latest === nativeLatest
                        ? `${user.role === "tenant" ? "Учтено в расчёте" : "Подтверждено в 1С"}: ${readingMonthLabel(nativeLatest.period).toLocaleLowerCase("ru-RU")}.`
                        : "",
                    ].filter(Boolean).join(" ")}
                  </p>
                )}
                {meter.scope === "common" ? <Input name="accountId" type="hidden" value="" /> : <label>
                  Лицевой счёт
                  <Select
                    name="accountId"
                    aria-label="Лицевой счёт"
                    required={accountRequired}
                    defaultValue={
                      accountRequired && availableAccounts.length === 1
                        ? availableAccounts[0].id
                        : ""
                    }
                  >
                    <option value="">
                      {accountRequired
                        ? "Выберите лицевой счёт"
                        : "Без лицевого счёта"}
                    </option>
                    {availableAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.number} · {a.sourceName}
                      </option>
                    ))}
                  </Select>
                  {accountRequired && !availableAccounts.length && (
                    <small className="field-hint">
                      Для этого прибора нет доступного лицевого счёта.
                      Обратитесь к управляющему.
                    </small>
                  )}
                </label>}
                <ReadingValueField
                  key={`${meter.id}:${latest?.value ?? meter.initialValue}`}
                  previous={latest?.value ?? meter.initialValue}
                  unit={measurementUnit}
                  unitId={readingUnitId}
                  onBelowPrevious={setValueBelowPrevious}
                />
                <ReadingPhotoField required={Boolean(period?.photoRequired)} />
                <FileTransferProgress state={transfer.state} />
              </Fragment>
            )}
            {!sendBlocked && (
              <div className="reading-submit-actions">
                <Button
                  variant="primary"
                  type="submit"
                  busy={resource.busy}
                  disabled={
                    !meter ||
                    !period ||
                    valueBelowPrevious ||
                    (accountRequired && !availableAccounts.length)
                  }
                >
                  {transfer.state?.stage === "failed" ? "Повторить отправку" : "Отправить на проверку"}
                </Button>
              </div>
            )}
          </form>
        </SidePanel>
      )}
    </section>
  );
}
