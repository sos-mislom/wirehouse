import { useEffect, useRef, useState } from "react";
import type {
  AccountingSource,
  ExchangeJournalItem,
} from "../../../../../packages/contracts/src/accounting";
import {
  journalElapsedSeconds,
  journalIssue,
  journalStatus,
} from "../../../../../packages/contracts/src/exchange-journal";
import { apiRequest, authenticatedFetch } from "../../api/client";
import { deliverFile } from "../../platform/native";
import { Button, IconButton, Select } from "../../ui";
import { ActionIcon, Feedback, date } from "./shared";
import { Register } from "./Register";
import { usePagedResource } from "./usePagedResource";

function elapsed(seconds: number | null) {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч ${minutes % 60} мин`;
  return `${Math.floor(hours / 24)} дн. ${hours % 24} ч`;
}

export function ExchangeJournal({
  token,
  sources,
}: {
  token: string;
  sources: AccountingSource[];
}) {
  const [direction, setDirection] = useState(""),
    [status, setStatus] = useState(""),
    [sourceId, setSourceId] = useState(""),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const pending = useRef(false);
  const exportRequest = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setExporting(false);
    return () => {
      exportRequest.current?.abort();
      exportRequest.current = null;
    };
  }, [token]);
  const path =
    "/api/accounting/exchange?" +
    new URLSearchParams({ direction, status, sourceId });
  const resource = usePagedResource<ExchangeJournalItem>(
    token,
    path,
    "Сообщения",
  );
  const hasPending = resource.items.some((row) => row.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasPending]);
  async function download() {
    if (exportRequest.current) return;
    const request = new AbortController();
    exportRequest.current = request;
    setExporting(true);
    setError("");
    try {
      const filters = new URLSearchParams({
        sourceId,
        direction,
        status,
        q: resource.query,
      });
      const response = await authenticatedFetch(
        `/api/accounting/exchange.xlsx?${filters}`,
        token,
        { signal: request.signal },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "Не удалось скачать журнал");
      }
      const file = await response.blob();
      if (!request.signal.aborted)
        await deliverFile(file, "Журнал обмена.xlsx");
    } catch (e) {
      if (!request.signal.aborted) setError((e as Error).message);
    } finally {
      if (exportRequest.current === request) {
        exportRequest.current = null;
        setExporting(false);
      }
    }
  }
  async function retry(row: ExchangeJournalItem) {
    if (pending.current) return;
    pending.current = true;
    setBusy(row.direction + row.id);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/api/accounting/${row.direction}/${row.id}/retry`, {
        token,
        method: "POST",
        body: {},
      });
      resource.reload();
      setNotice("Повторная обработка запрошена. Результат появится в журнале.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      pending.current = false;
      setBusy("");
    }
  }
  return (
    <div className="business-stack">
      <Feedback error={error || resource.error} notice={notice} />
      <Register
        title="Сообщения"
        rows={resource.items.map((row) => ({
          ...row,
          eventId: row.id,
          id: row.direction + ":" + row.id,
        }))}
        pagination={resource}
        action={
          <IconButton
            label="Скачать журнал обмена в Excel"
            busy={exporting}
            onClick={() => void download()}
          >
            <ActionIcon name="download" />
          </IconButton>
        }

        filters={
          <>
            <label>
              Направление
              <Select
                value={direction}
                onChange={(e) => {
                  setDirection(e.target.value);
                  resource.setOffset(0);
                }}
              >
                <option value="">Все</option>
                <option value="inbox">Входящие</option>
                <option value="outbox">Исходящие</option>
              </Select>
            </label>
            <label>
              Результат
              <Select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  resource.setOffset(0);
                }}
              >
                <option value="">Все</option>
                <option value="pending">В очереди</option>
                <option value="applied">Обработано</option>
                <option value="failed">Ошибка</option>
              </Select>
            </label>
            <label>
              Источник
              <Select
                value={sourceId}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  resource.setOffset(0);
                }}
              >
                <option value="">Все</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {sources.some(
                      (other) => other.id !== s.id && other.name === s.name,
                    )
                      ? ` · ${s.id}`
                      : ""}
                  </option>
                ))}
              </Select>
            </label>
          </>
        }
        columns={[
          {
            key: "message",
            label: "Сообщение",
            render: (r) => (
              <>
                <strong>{r.messageId}</strong>
                <small>
                  {r.direction === "inbox" ? "Входящее" : "Исходящее"} ·{" "}
                  {r.sourceName}
                </small>
              </>
            ),
          },
          {
            key: "status",
            label: "Результат",
            render: (r) => (
              <>
                {journalStatus[r.status]}
                {r.status === "failed" && <small>{journalIssue(r)}</small>}
              </>
            ),
          },
          {
            key: "elapsed",
            label: "Время",
            render: (r) => (
              <>
                {elapsed(journalElapsedSeconds(r, now))}
                <small>
                  {r.status === "pending"
                    ? "В очереди"
                    : "До последнего изменения"}
                </small>
              </>
            ),
          },
          {
            key: "date",
            label: "Получено",
            render: (r) => date(r.createdAt),
            optional: true,
          },
          {
            key: "tries",
            label: "Попытки",
            render: (r) => r.attempts,
            optional: true,
          },
          {
            key: "retry",
            label: "Действие",
            render: (r) =>
              r.status === "failed" ? (
                <Button
                  disabled={Boolean(busy)}
                  busy={busy === r.direction + r.eventId}
                  onClick={() => void retry({ ...r, id: r.eventId })}
                >
                  Повторить
                </Button>
              ) : r.nextAttemptAt ? (
                date(r.nextAttemptAt)
              ) : (
                "—"
              ),
          },
        ]}
        empty="Сообщений по выбранным условиям нет. Измените поиск или фильтры."
      />
    </div>
  );
}
