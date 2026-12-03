import type { handoverStatuses } from "../../../../../packages/contracts/src/handover";

export type Status = (typeof handoverStatuses)[number];
export const statusLabels = {
  planned: "Запланирован",
  inspected: "Осмотрен",
  defects: "Есть замечания",
  corrected: "Готов к передаче",
  act_signed: "Акт подписан",
  keys_transferred: "Ключи переданы",
} satisfies Record<Status, string>;
export const resultLabels = {
  ok: "В порядке",
  defect: "Замечание",
  not_applicable: "Не применимо",
};
export const defectLabels = {
  open: "Открыто",
  resolved: "Устранено",
  verified: "Проверено",
};
export type Summary = {
  id: string;
  leaseId: string;
  unitId: string;
  title: string;
  plannedAt: string;
  status: Status;
};
export type DocumentPin = {
  documentId: string;
  version: number;
  name: string;
  source: string;
};
export type ChecklistItem = {
  id: string;
  label: string;
  required: boolean;
  result: keyof typeof resultLabels | null;
  comment: string;
};
export type Defect = {
  id: string;
  title: string;
  description: string;
  status: keyof typeof defectLabels;
  responsibleId: string | null;
  dueAt: string | null;
  checklistItemId: string | null;
  ticketId: string | null;
  ticketNumber?: string | null;
  documents: { id: string; snapshot: DocumentPin }[];
};
export type Inspection = Summary & {
  revision: number;
  participantIds: string[];
  participants: { userId: string; name: string }[];
  checklist: ChecklistItem[];
  defects: Defect[];
  actSnapshot: DocumentPin | null;
  documents?: { id: string; purpose: "photo" | "act" | "protocol"; snapshot: DocumentPin & { inspectionRevision?: number } }[];
  keysComment: string | null;
  signedAt: string | null;
  keysTransferredAt: string | null;
  history: {
    id: string;
    defectId: string | null;
    type: string;
    actorName: string;
    reason: string;
    occurredAt: string;
  }[];
};
export const eventLabels: Record<string, string> = {
  handover_planned: "Осмотр назначен",
  handover_rescheduled: "План осмотра изменён",
  handover_checklist_updated: "Чек-лист обновлён",
  handover_inspect: "Осмотр завершён",
  handover_defects_recorded: "Есть замечания",
  handover_correct: "Готовность подтверждена",
  handover_sign_act: "Подписание акта зафиксировано",
  handover_transfer_keys: "Ключи переданы",
  handover_defect_created: "Добавлено замечание",
  handover_defect_updated: "Изменено замечание",
  handover_defect_resolve: "Замечание устранено",
  handover_defect_verify: "Устранение проверено",
  handover_defect_reopen: "Замечание открыто повторно",
  handover_defect_ticket_created: "Создана заявка на устранение",
};
export type Save = (
  suffix: string,
  method: "POST" | "PUT",
  body: object,
) => Promise<boolean>;
export const field = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();
export const displayTime = (time: string) =>
  new Date(time).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
  });
export const inputTime = (time: string) => {
  const date = new Date(time);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
};
