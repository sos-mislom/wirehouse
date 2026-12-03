import {
  journalElapsedSeconds,
  journalIssue,
  journalStatus,
} from "../../../../packages/contracts/src/exchange-journal.ts";
import { businessError } from "../domain/accounting.js";
import { buildReportFile } from "./report-file.js";

const columns = Object.entries({
  messageId: "Сообщение",
  direction: "Направление",
  source: "Источник",
  sourceId: "Идентификатор источника",
  status: "Результат",
  issue: "Причина ошибки",
  attempts: "Попытки",
  created: "Поступило в журнал (UTC)",
  updated: "Последнее изменение (UTC)",
  processing: "До последнего изменения, с",
  waiting: "Возраст в очереди на дату отчёта, с",
  snapshot: "Дата отчёта (UTC)",
}).map(([key, label]) => ({ key, label }));

export async function exchangeJournalReport(db, query) {
  const limit = 5000;
  const items = await db.exchangeExportRows(query, limit);
  if (items.length > limit)
    throw businessError(
      "В отчёте больше 5 000 сообщений. Уточните фильтры.",
      413,
      "REPORT_TOO_LARGE",
    );
  const snapshot = new Date();
  const rows = items.map((item) => {
    const seconds = journalElapsedSeconds(item, snapshot.getTime());
    const waiting = item.status === "pending";
    return {
      messageId: item.messageId,
      direction: item.direction === "inbox" ? "Входящее" : "Исходящее",
      source: item.sourceName,
      sourceId: item.sourceId,
      status: journalStatus[item.status],
      issue: journalIssue(item),
      attempts: item.attempts,
      created: item.createdAt ? new Date(item.createdAt) : null,
      updated: item.updatedAt ? new Date(item.updatedAt) : null,
      processing: waiting ? null : seconds,
      waiting: waiting ? seconds : null,
      snapshot,
    };
  });
  return buildReportFile({
    title: "Журнал обмена",
    columns,
    rows,
    format: "xlsx",
  });
}
