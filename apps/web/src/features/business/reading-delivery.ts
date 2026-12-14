import type { ReadingSubmission } from "../../../../../packages/contracts/src/business-workflows";

export type ReadingDeliveryStatus = NonNullable<ReadingSubmission["accountingStatus"]>;
export const readingDeliveryLabels: Record<ReadingDeliveryStatus, string> = {
  not_required: "Не требуется",
  not_accepted: "Не передавалось",
  pending: "Ожидает передачи",
  failed: "Ошибка передачи",
  unconfirmed: "Нет подтверждения 1С",
  transferred: "Передано в 1С",
};

/** Review and delivery are independent. Older servers may omit delivery status. */
export function readingDeliveryStatus(reading: ReadingSubmission): ReadingDeliveryStatus {
  if (!reading.sourceId) return "not_required";
  if (reading.status !== "accepted") return "not_accepted";
  if (reading.accountingStatus === "pending" || reading.accountingStatus === "failed" || reading.accountingStatus === "unconfirmed") return reading.accountingStatus;
  if (reading.accountingTransferredAt && Number.isFinite(Date.parse(reading.accountingTransferredAt))) return "transferred";
  if (reading.accountingStatus === "transferred") return "unconfirmed";
  return "pending";
}

export function matchesReadingDelivery(reading: ReadingSubmission, filter: string): boolean {
  if (!filter) return true;
  const status = readingDeliveryStatus(reading);
  return filter === "not_transferred"
    ? reading.status === "accepted" && ["pending", "failed", "unconfirmed"].includes(status)
    : status === filter;
}

/** Tenants see the outcome in their own words; 1С delivery states are internal. */
export function tenantReadingDeliveryLabel(status: ReadingDeliveryStatus): string | null {
  if (status === "transferred") return "Учтено в расчёте";
  if (status === "not_required" || status === "not_accepted") return null;
  return "Передаётся в расчёт";
}
