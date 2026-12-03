import type { ExchangeJournalItem } from "./accounting.js";

type Timing = Pick<ExchangeJournalItem, "status" | "createdAt" | "updatedAt">;

/** Pending rows accumulate time even while a claim/retry updates updatedAt. */
export function journalElapsedSeconds(row: Timing, snapshot: number) {
  const start = Date.parse(row.createdAt);
  const end = row.status === "pending" ? snapshot : Date.parse(row.updatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
    return null;
  return Math.floor((end - start) / 1000);
}

export const journalStatus = {
  pending: "В очереди",
  applied: "Обработано",
  failed: "Ошибка",
};

// Adapter errors can contain credentials, DTO contents or native stack traces.
// Only known categories leave the journal in downloads or rendered error labels.
export function journalIssue(
  row: Pick<ExchangeJournalItem, "status" | "direction" | "error">,
) {
  if (row.status !== "failed") return "";
  const code = row.error ?? "";
  if (code === "ACCOUNTING_ACK_TIMEOUT")
    return "Истёк срок подтверждения доставки";
  if (code === "NATIVE_PERIOD_ALREADY_RECORDED" || code === "PERIOD_ALREADY_RECEIVED")
    return "Показание за период уже зарегистрировано";
  if (code === "NATIVE_PREVIOUS_READING_CONFLICT" || code === "PREVIOUS_READING_CONFLICT")
    return "Изменилось предыдущее показание";
  if (code === "NATIVE_METER_NOT_IN_CONTRACT")
    return "Прибор отсутствует в договоре";
  if (code === "NATIVE_READING_NOT_POSTED")
    return "Документ показания не проведён";
  if (code.startsWith("Не сопоставлен") || code === "MISSING_MAPPING")
    return "Отсутствует сопоставление";
  if (
    code.startsWith("Версия сопоставления устарела") ||
    code === "STALE_VERSION"
  )
    return "Устаревшая версия сопоставления";
  return row.direction === "inbox"
    ? "Сайт не обработал сообщение"
    : "Источник не подтвердил обработку";
}
