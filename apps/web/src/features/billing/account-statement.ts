import type { StatementLine } from "../../../../../packages/contracts/src/accounting";
import type { Locale } from "../../projectData";
import { formatBillingMoney } from "./format";

const statuses: Record<string, { ru: string; en: string }> = {
  active: { ru: "Активна", en: "Active" },
  inactive: { ru: "Неактивна", en: "Inactive" },
  draft: { ru: "Черновик", en: "Draft" },
  posted: { ru: "Проведено", en: "Posted" },
  cancelled: { ru: "Отменено", en: "Cancelled" },
  confirmed: { ru: "Подтверждено", en: "Confirmed" },
  paid: { ru: "Оплачено", en: "Paid" },
};

export function statementLineStatus(
  status: StatementLine["status"],
  locale: Locale = "ru",
) {
  if (!status) return locale === "ru" ? "Не передан" : "Not provided";
  return statuses[status]?.[locale] ?? status;
}

export function statementLineMoney(
  amount: number,
  currency: StatementLine["currency"],
  locale: Locale = "ru",
) {
  // RUB is the existing statement contract's default, not an exchange rate.
  // An explicitly supplied currency changes formatting only, never the value.
  if (!currency || currency === "RUB")
    return formatBillingMoney(amount, locale);
  return new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function statementLineVatRate(
  rate: NonNullable<StatementLine["vatRate"]>,
  locale: Locale = "ru",
) {
  return typeof rate === "number"
    ? `${new Intl.NumberFormat(locale === "ru" ? "ru-RU" : "en-US").format(rate)} %`
    : rate;
}
