import { calendarDate, remainingDays } from "./calendar";
import { slaState } from "../../../../packages/contracts/src/domain";
import { copy, type Locale } from "../projectData";
import {
  type CommentDelivery,
  type FinanceSummary,
  type Ticket,
} from "./types";

export const formatDate = (value: string | null, locale: Locale) => {
  if (!value) {
    return "—";
  }

  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(calendarDate(value));
};

export const daysUntil = (isoDate: string | null) => {
  if (!isoDate) {
    return null;
  }

  return remainingDays(isoDate);
};

export const formatMoney = (value: number, locale: Locale) =>
  new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(value);

export const formatCompactMoney = (value: number, locale: Locale) =>
  new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", {
    style: "currency",
    currency: "RUB",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);

/** "53,6 %" in Russian, "53.6%" in English: one rule for every share. */
export const formatPercent = (value: number | null | undefined, locale: Locale) =>
  value == null || !Number.isFinite(Number(value))
    ? "—"
    : `${new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 1 }).format(Number(value))}${locale === "ru" ? "\u00a0%" : "%"}`;

/** Russian numbers read as "+7 912 345-67-89"; anything else stays as stored. */
export const formatPhone = (value: string | null | undefined) => {
  if (!value) return "—";
  const digits = value.replace(/\D/g, "");
  const ru = digits.length === 11 && /^[78]/.test(digits) ? digits.slice(1) : digits.length === 10 && digits.startsWith("9") ? digits : "";
  return ru
    ? `+7 ${ru.slice(0, 3)} ${ru.slice(3, 6)}-${ru.slice(6, 8)}-${ru.slice(8)}`
    : value;
};

export const formatArea = (value: number, locale: Locale) =>
  `${new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", {
    maximumFractionDigits: 0,
  }).format(value)} м²`;

export const formatDateTime = (value: string | null, locale: Locale) => {
  if (!value) {
    return "—";
  }

  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : "en-US", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
};

export const formatChannel = (value: string, locale: Locale) => {
  if (value === "telegram") {
    return "Telegram";
  }
  if (value === "vk") {
    return "VK";
  }
  if (value === "whatsapp") {
    return "WhatsApp";
  }
  return locale === "ru" ? "Система" : "System";
};

export const getChatRoleLabel = (
  role: string | null,
  locale: Locale,
  isTenantView: boolean,
) => {
  if (role === "tenant") {
    return isTenantView
      ? locale === "ru"
        ? "Вы"
        : "You"
      : locale === "ru"
        ? "Арендатор"
        : "Tenant";
  }
  if (role === "worker") {
    return locale === "ru" ? "Служба эксплуатации" : "Operations";
  }
  if (role === "manager" || role === "admin") {
    return locale === "ru" ? "Управляющая команда" : "Management team";
  }
  return locale === "ru" ? "Система" : "System";
};

export const supportedFileHint = (locale: Locale) =>
  locale === "ru"
    ? "Можно приложить фото, видео, PDF, DOC/DOCX, XLS/XLSX, JPG/PNG, TXT или CSV."
    : "You can attach photos, videos, PDF, DOC/DOCX, XLS/XLSX, JPG/PNG, TXT, or CSV.";

export const formatFileSize = (value: number, locale: Locale) => {
  if (value < 1024) {
    return `${value} B`;
  }
  if (value < 1024 * 1024) {
    return `${new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 1 }).format(value / 1024)} KB`;
  }
  return `${new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 1 }).format(value / (1024 * 1024))} MB`;
};

export const arrayBufferToBase64 = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += chunkSize) {
    chunks.push(
      String.fromCharCode(...bytes.subarray(index, index + chunkSize)),
    );
  }
  return window.btoa(chunks.join(""));
};

export const formatDeliveryNotice = (
  baseMessage: string,
  delivery: CommentDelivery | undefined,
  locale: Locale,
) => {
  if (!delivery || delivery.channels.length === 0) {
    return baseMessage;
  }
  const channels = delivery.channels
    .map((channel) => formatChannel(channel, locale))
    .join(", ");
  return locale === "ru"
    ? `${baseMessage}. Отправлено: ${channels}`
    : `${baseMessage}. Sent to: ${channels}`;
};

export const priorityWeight: Record<string, number> = {
  urgent: 4,
  high: 3,
  medium: 2,
  low: 1,
};

// One rounding rule for every deadline on every screen: hours under a day,
// whole days under two months, then months ("12 ч", "84 дн.", "3 мес.").
export const formatDuration = (hours: number, locale: Locale) => {
  const ru = locale === "ru";
  if (hours < 24) return `${Math.max(1, Math.ceil(hours))} ${ru ? "ч" : "h"}`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days} ${ru ? "дн." : "d"}`;
  return `${Math.round(days / 30)} ${ru ? "мес." : "mo"}`;
};

export const getSlaState = (ticket: Ticket | null, locale: Locale) => {
  const value = slaState(ticket);
  // Grey, not green: a finished ticket may still have missed its deadline.
  if (value.state === "none") return { tone: "muted", label: "Срок не задан" };
  // The status ("Закрыта", "Решена") already says it; lists show no deadline.
  if (value.state === "finished")
    return { tone: "muted", label: "—", finished: true };
  const duration = formatDuration(value.hours, locale);
  if (value.state === "overdue")
    return { tone: "critical", label: `Просрочено ${duration}` };
  return {
    tone: value.state === "warning" ? "warning" : "neutral",
    label: `Осталось ${duration}`,
  };
};

type StatusTicket = { status: string; workState?: string | null; assignedTo?: string | null };

/**
 * One name and colour for a ticket's state on every screen: lists, cards,
 * the ticket path and the worker's app. The work-order state refines the
 * coarse status (a "completed" ticket is "На приёмке" until accepted).
 * `tone` is a status-pill modifier, see "Status colours" in tokens.css.
 */
export const getTicketStatus = (ticket: StatusTicket, locale: Locale) => {
  const ru = locale === "ru";
  const { status, workState: work } = ticket;
  if (work === "awaiting_approval" && ["new", "accepted"].includes(status))
    return { tone: "waiting_tenant", label: ru ? "На согласовании" : "Awaiting approval" };
  if (work === "refused")
    return { tone: "waiting_tenant", label: ru ? "Ожидает переназначения" : "Awaiting reassignment" };
  if (work === "paused" && status === "in_progress")
    return { tone: "deferred", label: ru ? "Приостановлена" : "Paused" };
  if (work === "awaiting_acceptance" && ["completed", "resolved"].includes(status))
    return { tone: "waiting_tenant", label: ru ? "На приёмке" : "In review" };
  if (status === "new" && ticket.assignedTo)
    return { tone: "accepted", label: ru ? "Назначена" : "Assigned" };
  return { tone: status, label: getTicketStatusLabel(status, locale) };
};

export const getTicketStatusLabel = (status: string | null, locale: Locale) => {
  const labels = copy[locale].ticketStatuses as Record<string, string>;
  return status ? (labels[status] ?? status) : "—";
};

export const getImportApprovalStatusLabel = (
  status: string,
  locale: Locale,
) => {
  if (status === "pending") {
    return locale === "ru" ? "ожидает" : "pending";
  }
  if (status === "approved") {
    return locale === "ru" ? "подтверждён" : "approved";
  }
  if (status === "rejected") {
    return locale === "ru" ? "отклонён" : "rejected";
  }
  return status;
};

export const getCollectionBasisLabel = (
  finance: FinanceSummary,
  locale: Locale,
) =>
  `${formatCompactMoney(finance.collectionPaid, locale)} / ${formatCompactMoney(finance.collectionBilled, locale)}`;

export const paymentMethodLabel = (method: string) =>
  ({
    bank_transfer: "Банковский перевод",
    invoice: "Счёт",
    cash: "Наличные",
    card: "Карта",
  })[method] ?? method;

export const reconciliationLabel = (status: string) =>
  ({
    matched: "Сверено",
    overpaid: "Переплата",
    partial: "Частичная оплата",
    overdue: "Просрочено",
    unpaid: "Ожидается оплата",
  })[status] ?? status;

export const countLabel = (count: number, forms: string[]) =>
  `${count} ${forms[count % 100 >= 11 && count % 100 <= 14 ? 2 : count % 10 === 1 ? 0 : count % 10 >= 2 && count % 10 <= 4 ? 1 : 2]}`;

/**
 * Caption under the tenant's or worker's name: who they act for and where.
 * A tenant reads as the company with its properties ("ООО Ромашка · 2
 * объекта"); the UI's currently selected property is not their binding.
 */
export const personalIdentityCaption = (
  roleLabel: string,
  role: string,
  overview: {
    properties: { id: string; name: string }[];
    units: { id: string; propertyId: string }[];
    leases: { unitId: string }[];
    tenants?: { name: string }[];
  },
) => {
  const unitProperty = new Map(overview.units.map((unit) => [unit.id, unit.propertyId]));
  const leased = new Set(overview.leases.map((lease) => unitProperty.get(lease.unitId)).filter(Boolean));
  const properties =
    role === "tenant" && leased.size
      ? overview.properties.filter((property) => leased.has(property.id))
      : overview.properties;
  const companies = role === "tenant" ? [...new Set((overview.tenants ?? []).map((row) => row.name).filter(Boolean))] : [];
  const who = companies.length === 1 ? companies[0] : roleLabel;
  const where =
    properties.length === 1
      ? properties[0].name
      : properties.length > 1
        ? countLabel(properties.length, ["объект", "объекта", "объектов"])
        : "";
  return where ? `${who} · ${where}` : who;
};
