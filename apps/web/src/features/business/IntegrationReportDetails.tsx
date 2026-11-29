import { useState } from "react";
import type { IntegrationReport } from "../../../../../packages/contracts/src/integration-operations";
import { SidePanel } from "../../ui/SidePanel";
import { Badge } from "../../ui";
import { Feedback, Register, useResource } from "./shared";

type Issue = { reason?: string; kind?: string; recordLabel?: string; externalId?: string; phone?: string; userId?: string; unitId?: string; tenantId?: string; tenantIds?: string[]; externalIds?: string[]; fields?: string[]; nativeVersion?: number; siteVersion?: number };
type Detail = { item: IntegrationReport & { report: { issues: Issue[] } }; total: number; offset: number; limit: number };
const reasons: Record<string, string> = {
  missing_in_site: "Запись не получена сайтом", missing_in_native: "Запись отсутствует в снимке 1С", version_behind: "На сайте предыдущая версия", version_ahead: "Версия сайта опережает снимок", snapshot_missing: "Нет исходного снимка", snapshot_mismatch: "Поля не совпадают", canonical_missing: "Связанная запись не найдена", canonical_tenant_missing: "Контрагент не найден", contact_phone_missing: "Нет контактного телефона", duplicate_tenant_phone: "Телефон у нескольких контрагентов", duplicate_user_phone: "Телефон у нескольких пользователей", phone_user_owner_mismatch: "Пользователь связан с другим контрагентом", unit_multiple_active_tenants: "У помещения несколько арендаторов", user_unit_owner_mismatch: "Доступ к помещению другого арендатора",
};
const kinds: Record<string, string> = { properties: "Объект", units: "Помещение", tenants: "Контрагент", leases: "Договор", meters: "Счётчик", accounts: "Лицевой счёт", statements: "Выписка" };
const fields: Record<string, string> = { name: "Название", address: "Адрес", totalArea: "Общая площадь", rentableArea: "Арендуемая площадь", warehouseClass: "Класс объекта", number: "Номер", floor: "Этаж", area: "Площадь", type: "Тип", building: "Корпус", entrance: "Подъезд", inn: "ИНН", contactName: "Контактное лицо", phone: "Телефон", email: "Электронная почта", contractNumber: "Номер договора", startDate: "Начало договора", endDate: "Окончание договора", stage: "Состояние договора", ratePerSqm: "Ставка аренды", deposit: "Обеспечительный платёж", indexationPct: "Индексация", resource: "Ресурс", scope: "Тип счётчика", serialNumber: "Заводской номер", initialValue: "Начальное показание", confirmedReading: "Последнее показание 1С", coefficient: "Коэффициент", decimalPlaces: "Точность показаний", tariff: "Тариф", active: "Действует", deleted: "Удаление в 1С", validFrom: "Начало лицевого счёта", validTo: "Окончание лицевого счёта", status: "Статус", period: "Период", opening: "Входящий остаток", charged: "Начислено", paid: "Оплачено", closing: "Исходящий остаток", lines: "Строки начислений", propertyExternalId: "Объект", unitExternalId: "Помещение", tenantExternalId: "Контрагент", leaseExternalId: "Договор", accountExternalId: "Лицевой счёт" };
export function IntegrationReportDetails({ token, report, sourceName, onClose }: { token: string; report: IntegrationReport; sourceName: string; onClose: () => void }) {
  const [offset, setOffset] = useState(0), [limit, setLimit] = useState(50);
  const resource = useResource<Detail>(token, `/api/accounting/reports/${report.id}?offset=${offset}&limit=${limit}`, { item: { ...report, report: { issues: [] } }, total: Number(report.report.issueCount ?? 0), offset: 0, limit });
  return <SidePanel title={`${report.kind === "bootstrap" ? "Сопоставления" : "Сверка"} · ${sourceName}`} onClose={onClose}>
    <div className="business-stack">
      <Badge tone={report.status === "ok" ? "success" : "warning"}>{report.status === "ok" ? "Расхождений нет" : `Расхождений: ${resource.data.total}`}</Badge>
      <Feedback {...resource} />
      <Register title="Результат проверки" exportOptions={{token,kind:'integration-issues',reportId:report.id,allRows:true}} rows={resource.data.item.report.issues.map((row, index) => ({ ...row, id: String(offset + index) }))} loading={resource.loading} searchable={false} pagination={{ query: "", setQuery: () => {}, offset, setOffset, limit, setLimit, total: resource.data.total, loading: resource.loading }} empty="Проверенные данные совпадают." columns={[
        { key: "reason", label: "Что проверить", render: row => reasons[row.reason ?? ""] ?? "Требуется проверка сопоставления" },
        { key: "record", label: "Запись", render: row => <span className="integration-reference"><span>{row.recordLabel || (row.kind && kinds[row.kind]) || "Контрагент"}{row.phone && ` · ${row.phone}`}</span><small>{row.externalId ?? row.externalIds?.join(" · ") ?? row.unitId ?? row.tenantId ?? row.tenantIds?.join(" · ") ?? row.userId ?? "—"}</small></span> },
        { key: "values", label: "Различия", render: row => row.fields?.map(field => fields[field] ?? field).join(", ") ?? (row.nativeVersion !== undefined ? `1С: ${row.nativeVersion} · сайт: ${row.siteVersion ?? "—"}` : "—"), optional: true },
      ]} />
    </div>
  </SidePanel>;
}
