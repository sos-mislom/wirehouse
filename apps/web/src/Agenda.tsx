import { SidePanel } from "./ui/SidePanel";
import { useLiveQuery } from "./realtime/RealtimeContext";
import {
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";
import type {
  AgendaDto,
  AgendaItemDto,
  AgendaKind,
  RenewalDto,
  RenewalStatus,
} from "../../../packages/contracts/src/agenda";
import "./agenda.css";
import { apiRequest, authenticatedFetch } from "./api/client";
import { deliverFile } from "./platform/native";
import {
  agendaOperationsTarget,
  type OperationsRoute,
} from "./shared/operations-route";
import { parseAgendaRoute, type AgendaRoute } from "./shared/agenda-route";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
  Select,
  Textarea,
} from "./ui";
const kindLabels: Record<AgendaKind, string> = {
  lease: "Договоры",
  payment: "Оплаты",
  maintenance: "ППР",
  ticket: "Заявки",
  warranty: "Гарантии",
};
const renewalLabels: Record<RenewalStatus, string> = {
  pending: "Связаться с арендатором",
  contacted: "Обсуждаем условия",
  renewing: "Готовим продление",
  leaving: "Планируется выезд",
};
const formatDate = (value: string) =>
  new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
type Props = {
  token: string;
  properties: { id: string; name: string }[];
  onTicket: (id: string) => void;
  onLease: (id: string) => void;
  onOperations: (target: OperationsRoute) => void;
  onBilling: () => void;
  route?: AgendaRoute;
  onRouteChange?: Dispatch<SetStateAction<AgendaRoute>>;
};
export function Agenda({
  token,
  properties,
  onTicket,
  onLease,
  onOperations,
  onBilling,
  route,
  onRouteChange,
}: Props) {
  const [localRoute, setLocalRoute] = useState(() => parseAgendaRoute({}));
  const context = route ?? localRoute;
  const { days, kind, propertyId: property } = context;
  const updateRoute = (patch: Partial<AgendaRoute>) =>
    (onRouteChange ?? setLocalRoute)((current) => ({ ...current, ...patch }));
  const unavailableProperty = Boolean(
    property && !properties.some((p) => p.id === property),
  );
  const [failure, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [renewalId, setRenewalId] = useState<string | null>(null);
  // Long overdue lists start folded; a few stay open.
  const [overdueOpen, setShowOverdue] = useState<boolean | null>(null);
  const query = new URLSearchParams({
    days,
    ...(property ? { propertyId: property } : {}),
  }).toString();
  const resource = useLiveQuery<AgendaDto | null>(
    token,
    `/api/agenda?${query}`,
    null,
    { enabled: !unavailableProperty },
  );
  const data = unavailableProperty ? null : resource.data;
  const loading = resource.loading && !resource.hasData;
  const error = unavailableProperty
    ? "Объект календаря недоступен. Выберите другой доступный объект."
    : failure || resource.error;
  async function download() {
    setExporting(true);
    setError("");
    try {
      const r = await authenticatedFetch(
        `/api/agenda/export.ics?${query}`,
        token,
        {
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!r.ok) throw new Error("Не удалось выгрузить календарь");
      await deliverFile(await r.blob(), "wirehouse-agenda.ics");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }
  const rows =
    data?.items.filter((item) => kind === "all" || item.kind === kind) ?? [];
  // Overdue obligations form one group on top; the rest go by day.
  const overdue = rows.filter((item) => item.overdue);
  const showOverdue = overdueOpen ?? overdue.length <= 3;
  const groups = new Map<string, AgendaItemDto[]>();
  for (const item of rows.filter((row) => !row.overdue))
    groups.set(item.date, [...(groups.get(item.date) ?? []), item]);
  const open = (item: AgendaItemDto) => {
    if (item.kind === "ticket") onTicket(item.entityId);
    else if (item.kind === "lease") onLease(item.entityId);
    else if (item.kind === "payment") onBilling();
    else {
      const target = agendaOperationsTarget(item);
      if (target) onOperations(target);
    }
  };
  const renewalItem = rows.find((item) => item.id === renewalId && item.renewal);
  const row = (item: AgendaItemDto) => (
    <li className="agenda-item" key={item.id} data-overdue={item.overdue || undefined}>
      <span className="agenda-item__when">
        <Badge tone={item.overdue ? "danger" : item.daysLeft === 0 ? "warning" : "neutral"}>
          {item.overdue
            ? `Просрочено на ${Math.abs(item.daysLeft)} дн.`
            : item.daysLeft === 0
              ? "Сегодня"
              : `Через ${item.daysLeft} дн.`}
        </Badge>
      </span>
      <div className="agenda-item__body">
        <h4>{item.title}</h4>
        <p>
          <span className="agenda-kind">{kindLabels[item.kind]}</span>
          {" · "}
          {item.propertyName}
          {item.unitNumber ? ` · помещение ${item.unitNumber}` : ""}
          {item.tenantName ? ` · ${item.tenantName}` : ""}
          {item.overdue ? ` · срок ${formatDate(item.date)}` : ""}
        </p>
      </div>
      {item.amount !== null && (
        <strong className="agenda-item__amount">
          {new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format(item.amount)}
        </strong>
      )}
      <div className="agenda-item__actions">
        {item.renewal && (
          <Button variant="secondary" onClick={() => setRenewalId(item.id)}>
            Продление: {renewalLabels[item.renewal.status]}
          </Button>
        )}
        {/* Stretched over the row: the whole line opens the record. */}
        <Button variant="text" className="agenda-item__open" onClick={() => open(item)}>
          Открыть{" "}
          {item.kind === "lease" ? "договор" : item.kind === "ticket" ? "заявку" : "раздел"}
        </Button>
      </div>
    </li>
  );
  return (
    <section className="mvp-page agenda-page">
      <PageHeader
        title="Сроки и работы"
        actions={
          <Button
            busy={exporting}
            disabled={!data?.items.length}
            onClick={() => void download()}
          >
            Скачать календарь
          </Button>
        }
      />
      <div className="agenda-filters">
        <Field label="Период">
          {(props) => (
            <Select
              {...props}
              value={days}
              onChange={(e) =>
                updateRoute({ days: e.target.value as AgendaRoute["days"] })
              }
            >
              {["7", "30", "60", "90"].map((v) => (
                <option key={v} value={v}>
                  Ближайшие {v} дней
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Объект">
          {(props) => (
            <Select
              {...props}
              value={property}
              onChange={(e) => updateRoute({ propertyId: e.target.value })}
            >
              <option value="">Все доступные объекты</option>
              {unavailableProperty && (
                <option value={property} disabled>
                  Недоступный объект
                </option>
              )}
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Тип события">
          {(props) => (
            <Select
              {...props}
              value={kind}
              onChange={(e) =>
                updateRoute({ kind: e.target.value as AgendaRoute["kind"] })
              }
            >
              <option value="all">Все события</option>
              {Object.entries(kindLabels).map(([id, name]) => (
                <option value={id} key={id}>
                  {name}
                  {data ? ` (${data.counts[id as AgendaKind]})` : ""}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <p className="field-hint">
        Просроченные обязательства включены. Файл календаря — снимок сроков без
        автоматической синхронизации.
      </p>
      {error && <Alert>{error}</Alert>}
      {loading && <p role="status">Загрузка сроков…</p>}
      {!loading && data && !rows.length && (
        <Card>
          <EmptyState title="На этот период событий нет">
            Измените период или тип события.
          </EmptyState>
        </Card>
      )}
      {overdue.length > 0 && (
        <section className="agenda-day agenda-day--overdue" aria-label={`Просрочено: ${overdue.length}`}>
          <h3>
            <button
              type="button"
              className="agenda-day__toggle"
              aria-expanded={showOverdue}
              onClick={() => setShowOverdue((value) => !value)}
            >
              Просрочено <span>{overdue.length}</span>
            </button>
          </h3>
          {showOverdue && <ul className="agenda-items">{overdue.map(row)}</ul>}
        </section>
      )}
      {[...groups].map(([date, items]) => (
        <section className="agenda-day" key={date} aria-label={formatDate(date)}>
          <h3>{formatDate(date)}</h3>
          <ul className="agenda-items">{items.map(row)}</ul>
        </section>
      ))}
      {renewalItem?.renewal && (
        <SidePanel
          title={`Продление: ${renewalItem.tenantName ?? renewalItem.title}`}
          description={renewalItem.title}
          onClose={() => setRenewalId(null)}
        >
          <RenewalEditor
            token={token}
            leaseId={renewalItem.entityId}
            value={renewalItem.renewal}
            onSaved={() => {
              void resource.load().catch(() => {});
            }}
          />
        </SidePanel>
      )}
    </section>
  );
}
function RenewalEditor({
  token,
  leaseId,
  value,
  onSaved,
}: {
  token: string;
  leaseId: string;
  value: RenewalDto;
  onSaved: (value: RenewalDto) => void;
}) {
  const [status, setStatus] = useState(value.status);
  const [note, setNote] = useState(value.note);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await apiRequest<{ item: RenewalDto }>(
        `/api/leases/${leaseId}/renewal`,
        {
          token,
          method: "PUT",
          body: { status, note, version: value.version },
        },
      );
      onSaved(result.item);
      setNotice("Решение сохранено");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="renewal-editor">
      <p className="renewal-editor__current">Сейчас: {renewalLabels[value.status]}</p>
      <form onSubmit={save}>
        <Field label="Следующий шаг">
          {(props) => (
            <Select
              {...props}
              value={status}
              onChange={(e) => setStatus(e.target.value as RenewalStatus)}
            >
              {Object.entries(renewalLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="Заметка по продлению"
          hint="Изменение здесь не продлевает сам договор."
        >
          {(props) => (
            <Textarea
              {...props}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        <div className="ui-actions">
          <Button variant="primary" type="submit" busy={busy}>
            Сохранить решение
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setStatus(value.status);
              setNote(value.note);
              setError("");
              setNotice("");
            }}
          >
            Отменить изменения
          </Button>
        </div>
        {value.updatedAt && (
          <small className="field-hint">
            {value.updatedByName} ·{" "}
            {new Date(value.updatedAt).toLocaleString("ru-RU")}
          </small>
        )}
      </form>
    </div>
  );
}
