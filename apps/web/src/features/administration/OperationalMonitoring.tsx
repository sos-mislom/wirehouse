import { useEffect } from "react";
import { IconButton } from "../../ui";
import {
  ActionIcon,
  Feedback,
  Register,
  useResource,
} from "../business/shared";
import { BackgroundJobsPanel } from "./BackgroundJobsPanel";
import { formatDateTime } from "../../shared/format";
import "./operational-monitoring.css";

type Metric = {
  group: string;
  method: string;
  statusClass: number;
  count: number;
  durationSumMs: number;
  maxDurationMs: number;
  histogram: number[];
};
export type OperationalSnapshot = {
  metrics: {
    startedAt: string;
    capturedAt: string;
    uptimeSeconds: number;
    windowMinutes: number;
    inFlight: number;
    totalRequests: number;
    histogramUpperBoundsMs: number[];
    requests: Metric[];
    database: {
      ok: boolean;
      durationMs: number;
      checkedAt: string;
      consecutiveFailures: number;
    } | null;
  };
  queues: {
    kind: string;
    pending: number;
    failed: number;
    oldest_seconds: number;
  }[];
  clients: { kind: string; platform: string; count: number }[];
  integrations?: {
    service: string;
    configured: number;
    unavailable: number;
    probing: number;
  }[];
  incidents: {
    id: string;
    incident_key: string;
    service: string;
    severity: string;
    state: string;
    value: number;
    threshold: number;
    opened_at: string;
    last_seen_at: string;
    resolved_at: string | null;
    occurrences: number;
  }[];
  pool: { total: number; idle: number; waiting: number };
  process: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    eventLoopDelayMs: { mean: number; max: number; p99: number };
  };
};
const groups: Record<string, string> = {
  auth: "Вход",
  tickets: "Заявки",
  readings: "Показания",
  accounting: "Учёт",
  integrations: "Обмен",
  documents: "Документы",
  operations: "Эксплуатация",
  registry: "Реестры",
  system: "Система",
  diagnostics: "Диагностика",
  health: "Проверка доступности",
  other: "Другие разделы",
};
const queues: Record<string, string> = {
  exchange_inbox: "Из 1С на сайт",
  exchange_outbox: "С сайта в 1С",
  notifications: "Уведомления",
};
const kinds: Record<string, string> = {
  runtime: "Ошибка приложения",
  unhandled_rejection: "Незавершённая операция",
  native_bridge: "Функция устройства",
  network_exhausted: "Нет ответа сервера",
};
const platforms: Record<string, string> = {
  web: "Браузер",
  android: "Android",
  ios: "iOS",
  windows: "Windows",
};
const services: Record<string, string> = {
  one_c: "1С",
  telegram: "Telegram",
  vk: "VK",
  smtp: "Почта",
  sms: "SMS",
  push: "Push",
  scanner: "Проверка файлов",
};
const duration = (seconds: number) =>
  seconds >= 86400
    ? `${Math.floor(seconds / 86400)} дн.`
    : seconds >= 3600
      ? `${Math.floor(seconds / 3600)} ч`
      : seconds >= 60
        ? `${Math.floor(seconds / 60)} мин`
        : `${Math.max(0, Math.floor(seconds))} с`;
const memory = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} МБ`;
function incidentLabel(key: string) {
  if (key === "api.errors") return "Ошибки сервера";
  if (key === "database.unavailable") return "База данных недоступна";
  if (key === "clients.errors") return "Ошибки в приложениях";
  const integration = key.match(
    /^integration\.(one_c|telegram|vk|smtp|sms|push|scanner)\.unavailable$/,
  );
  if (integration) return `${services[integration[1]]} · сервис недоступен`;
  const queue = key.match(
    /^queue\.(exchange_inbox|exchange_outbox|notifications)\.(failed|age)$/,
  );
  return queue
    ? `${queues[queue[1]]} · ${queue[2] === "failed" ? "ошибка отправки" : "ожидание больше 10 минут"}`
    : "Системный сигнал";
}
export function OperationalMonitoring({ token, page = false }: { token: string; page?: boolean }) {
  // As its own page the title is the page heading.
  const Title = page ? "h2" : "h3";
  const resource = useResource<OperationalSnapshot | null>(
    token,
    "/api/system/observability",
    null,
  );
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible")
        void resource.load().catch(() => {});
    }, 30000);
    return () => window.clearInterval(timer);
  }, [resource.load]);
  const data = resource.data;
  const totals = new Map<
    string,
    { id: string; count: number; errors: number; sum: number; max: number }
  >();
  for (const row of data?.metrics.requests ?? []) {
    const total = totals.get(row.group) ?? {
      id: row.group,
      count: 0,
      errors: 0,
      sum: 0,
      max: 0,
    };
    total.count += row.count;
    total.sum += row.durationSumMs;
    total.max = Math.max(total.max, row.maxDurationMs);
    if (row.statusClass === 5 || row.statusClass === 0)
      total.errors += row.count;
    totals.set(row.group, total);
  }
  return (
    <div className="operational-monitoring">
      <header className="operational-monitoring__header">
        <div>
          <Title>Состояние системы</Title>
          {data && (
            <small>
              Обновлено {formatDateTime(data.metrics.capturedAt, "ru")}
            </small>
          )}
        </div>
        <IconButton
          label="Обновить состояние системы"
          disabled={resource.refreshing}
          onClick={() => void resource.load().catch(() => {})}
        >
          <ActionIcon name="refresh" />
        </IconButton>
      </header>
      <Feedback error={resource.error} loading={resource.loading} />
      {data && (
        <>
          <dl className="operational-monitoring__summary">
            <div>
              <dt>База данных</dt>
              <dd
                className={
                  data.metrics.database?.ok === false
                    ? "operational-monitoring__danger"
                    : ""
                }
              >
                {!data.metrics.database
                  ? "Проверка ожидается"
                  : data.metrics.database.ok
                    ? "Доступна"
                    : "Недоступна"}
              </dd>
            </div>
            <div>
              <dt>Время работы</dt>
              <dd>{duration(data.metrics.uptimeSeconds)}</dd>
            </div>
            <div>
              <dt>Запросов за {data.metrics.windowMinutes} мин</dt>
              <dd>
                {data.metrics.requests.reduce((sum, row) => sum + row.count, 0)}
              </dd>
            </div>
          </dl>
          <Register
            title="Сигналы"
            rows={data.incidents}
            searchText={(row) => incidentLabel(row.incident_key)}
            columns={[
              {
                key: "name",
                label: "Событие",
                render: (row) => (
                  <strong>{incidentLabel(row.incident_key)}</strong>
                ),
              },
              {
                key: "state",
                label: "Состояние",
                render: (row) => (
                  <span
                    className={
                      row.state === "open"
                        ? "operational-monitoring__danger"
                        : ""
                    }
                  >
                    {row.state === "open" ? "Требует внимания" : "Устранено"}
                  </span>
                ),
              },
              {
                key: "seen",
                label: "Последняя проверка",
                render: (row) => formatDateTime(row.last_seen_at, "ru"),
              },
              {
                key: "count",
                label: "Повторений",
                render: (row) => row.occurrences,
                optional: true,
              },
            ]}
            empty="Сигналов о сбоях пока нет."
          />
          <Register
            title="Очереди"
            searchable={false}
            rows={data.queues.map((row) => ({ ...row, id: row.kind }))}
            searchText={(row) => queues[row.kind] ?? "Очередь"}
            columns={[
              {
                key: "name",
                label: "Направление",
                render: (row) => (
                  <strong>{queues[row.kind] ?? "Очередь"}</strong>
                ),
              },
              {
                key: "pending",
                label: "Ожидают",
                render: (row) => row.pending,
              },
              {
                key: "failed",
                label: "С ошибкой",
                render: (row) => row.failed,
              },
              {
                key: "age",
                label: "Максимальное ожидание",
                render: (row) =>
                  row.pending || row.failed
                    ? duration(row.oldest_seconds)
                    : "—",
              },
            ]}
          />
          {data.integrations && (
            <Register
              title="Контроль интеграций"
              searchable={false}
              rows={data.integrations.map((row) => ({
                ...row,
                id: row.service,
              }))}
              searchText={(row) => services[row.service] ?? "Сервис"}
              columns={[
                {
                  key: "service",
                  label: "Сервис",
                  render: (row) => (
                    <strong>{services[row.service] ?? "Сервис"}</strong>
                  ),
                },
                {
                  key: "tracked",
                  label: "Подключений",
                  render: (row) => row.configured,
                },
                {
                  key: "unavailable",
                  label: "Недоступно",
                  render: (row) => row.unavailable,
                },
                {
                  key: "probing",
                  label: "Проверяются",
                  render: (row) => row.probing,
                },
              ]}
              empty="Проверок внешних сервисов ещё нет."
            />
          )}
          <Register
            title={`Запросы за ${data.metrics.windowMinutes} мин`}
            rows={[...totals.values()]}
            searchText={(row) => groups[row.id] ?? "Раздел"}
            columns={[
              {
                key: "group",
                label: "Раздел",
                render: (row) => <strong>{groups[row.id] ?? "Раздел"}</strong>,
              },
              { key: "count", label: "Запросов", render: (row) => row.count },
              {
                key: "errors",
                label: "Ошибок сервера",
                render: (row) => row.errors,
              },
              {
                key: "mean",
                label: "Среднее время",
                render: (row) =>
                  `${row.count ? Math.round(row.sum / row.count) : 0} мс`,
              },
              {
                key: "max",
                label: "Максимум",
                render: (row) => `${Math.round(row.max)} мс`,
                optional: true,
              },
            ]}
            empty="В этом интервале запросов ещё нет."
          />
          <Register
            title="Приложения за 5 мин"
            searchable={false}
            rows={data.clients.map((row) => ({
              ...row,
              id: `${row.kind}-${row.platform}`,
            }))}
            searchText={(row) =>
              `${kinds[row.kind] ?? "Событие"} ${platforms[row.platform] ?? "Приложение"}`
            }
            columns={[
              {
                key: "kind",
                label: "Событие",
                render: (row) => kinds[row.kind] ?? "Событие",
              },
              {
                key: "platform",
                label: "Приложение",
                render: (row) => platforms[row.platform] ?? "Приложение",
              },
              { key: "count", label: "Количество", render: (row) => row.count },
            ]}
            empty="Приложения не сообщали об ошибках."
          />
          <dl className="operational-monitoring__resources">
            <div>
              <dt>Память процесса</dt>
              <dd>{memory(data.process.rssBytes)}</dd>
            </div>
            <div>
              <dt>Память приложения</dt>
              <dd>
                {memory(data.process.heapUsedBytes)} /{" "}
                {memory(data.process.heapTotalBytes)}
              </dd>
            </div>
            <div>
              <dt>Соединений с базой</dt>
              <dd>
                {data.pool.total} · свободно {data.pool.idle} · ожидают{" "}
                {data.pool.waiting}
              </dd>
            </div>
            <div>
              <dt>Максимальная задержка обработки</dt>
              <dd>{data.process.eventLoopDelayMs.max} мс</dd>
            </div>
          </dl>
        </>
      )}
      <BackgroundJobsPanel token={token} />
    </div>
  );
}
