import { calendarDate } from "../../shared/calendar";
import { Disclosure } from "../../ui/Disclosure";
import { useState } from "react";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { DocumentRegistry } from "../business/DocumentRegistry";
import { BotLinkPanel } from "../../MessengerButtons";
import { Button, IconButton } from "../../ui";
import { ActionIcon } from "../business/ActionIcon";
import {
  Row,
  currency,
  date,
  resourceNames,
  roleNames,
  specialtyNames,
  statusNames,
} from "./shared";
import type { OperationsModel } from "./useOperationsModel";
import { tabPermission } from "./shared";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { MaintenanceTeamName } from "../business/MaintenanceTeamSelect";
import {AuditEventDetails} from '../platform/AuditEventDetails';
import { hasKnownReadingTariff } from "./reading-tariff";
import { meterMeasurementLabel } from "../../../../../packages/contracts/src/meter-measurements";
import { serviceLabel, serviceUnitLabel } from "./service-catalog";
export function OperationCard({
  row,
  model,
}: {
  row: Row;
  model: OperationsModel;
}) {
  const {
    overview,
    tab,
    setDraft,
    setError,
    onUnit,
    unitName,
    data,
    tickets,
    onTicket,
    setReadingMeter,
    token,
    busy,
  } = model;
  const [view, setView] = useState("details");
  const documentContext =
    tab === "equipment"
      ? { entityType: "equipment" as const, entityId: row.id }
      : tab === "meters"
        ? { entityType: "meters" as const, entityId: row.id }
          : tab === "plans"
            ? { entityType: "maintenance_plans" as const, entityId: row.id }
          : null;
  return (
    <article className="operation-card" key={row.id}>
      <div className="mvp-card-head">
        <div>
          {row.propertyId && (
            <small>
              {overview.properties.find((p) => p.id === row.propertyId)?.name}
            </small>
          )}
        </div>
        {tab !== "users" && tabPermission[tab] &&
          hasPermission(model.user, tabPermission[tab]) && (
            <IconButton
              label="Изменить"
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft({
                  ...row,
                  ...(tab === "plans"
                    ? {
                        planYear:
                          row.planYear ??
                          Number(String(row.nextDate).slice(0, 4)),
                        quantity: row.quantity ?? 1,
                        normHours: row.normHours ?? 0,
                      }
                    : {}),
                  password: "",
                });
                setError("");
              }}
            >
              <ActionIcon name="edit" />
            </IconButton>
          )}
      </div>
      {documentContext && (
        <WorkspaceTabs
          label="Карточка записи"
          items={[
            { id: "details", label: "Сведения" },
            { id: "documents", label: "Документы" },
          ]}
          value={view}
          onChange={setView}
        />
      )}
      {documentContext && view === "documents" ? (
        <DocumentRegistry {...documentContext} />
      ) : (
        <>
          {tab === "equipment" && (
            <>
              <div className="operation-meta">
                {row.photoUrl && (
                  <img
                    src={row.photoUrl}
                    alt={row.name}
                    className="equipment-photo"
                    loading="lazy"
                  />
                )}
                <div>
                  <p>
                    {row.type} · {row.serialNumber || "Без номера"} ·{" "}
                    {statusNames[row.status]}
                  </p>
                  {row.unitId?<Button
                    variant="text"
                    type="button"
                    className="text-button"
                    onClick={() => onUnit(row.unitId)}
                  >
                    Помещение {unitName(row.unitId)}
                  </Button>:<p>Зона: {data.zones?.find((z)=>z.id===row.zoneId)?.name??'—'}</p>}
                  <p>Система: {data.systems?.find((s)=>s.id===row.systemId)?.name??'Не назначена'}</p>
                  <p>
                    Гарантия до {date(row.warrantyUntil)} · {currency(row.cost)}
                  </p>
                  <p>
                    Ответственный:{" "}
                    {data.users.find((u) => u.id === row.responsibleId)
                      ?.fullName || "Не назначен"}
                  </p>
                  <p className="preserve-lines">{row.specifications}</p>
                </div>
              </div>
              <Disclosure
                title={
                  <>
                    {" "}
                    История ремонтов и ППР (
                    {tickets.filter((t) => t.equipmentId === row.id).length}
                    ){" "}
                  </>
                }
              >
                {tickets
                  .filter((t) => t.equipmentId === row.id)
                  .map((t) => (
                    <Button
                      variant="plain"
                      type="button"
                      key={t.id}
                      className="mvp-list-button"
                      onClick={() => onTicket(t.id)}
                    >
                      {t.number} · {t.title} · {statusNames[t.status]}
                    </Button>
                  ))}
                {data.plans
                  .filter((p) => p.equipmentId === row.id)
                  .map((p) => (
                    <p key={p.id}>
                      ППР: {p.name} · {date(p.nextDate)}
                    </p>
                  ))}
              </Disclosure>
            </>
          )}
          {tab === "plans" && (
            <>
              <dl className="maintenance-plan-facts">
                <div><dt>Услуга ППР</dt><dd>{row.serviceId ? serviceLabel(data.services.find(service => service.id === row.serviceId) ?? { id: row.serviceId, name: "Недоступна" }) : "Не назначена"}</dd></div>
                <div>
                  <dt>Ответственная служба</dt>
                  <dd>
                    <MaintenanceTeamName
                      token={token}
                      value={row.responsibleTeamId}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Год плана</dt>
                  <dd>{row.planYear ?? String(row.nextDate).slice(0, 4)}</dd>
                </div>
                <div>
                  <dt>Количество / объем</dt>
                  <dd>
                    {new Intl.NumberFormat("ru-RU").format(row.quantity ?? 1)}
                  </dd>
                </div>
                <div>
                  <dt>Норматив</dt>
                  <dd>
                    {new Intl.NumberFormat("ru-RU").format(row.normHours ?? 0)}{" "}
                    ч
                  </dd>
                </div>
                {row.qualification && (
                  <div>
                    <dt>Квалификация</dt>
                    <dd>{row.qualification}</dd>
                  </div>
                )}
                {row.materials && (
                  <div>
                    <dt>Материалы / спецификация</dt>
                    <dd>{row.materials}</dd>
                  </div>
                )}
              </dl>
              <p>
                <span
                  className={`status-pill status-pill--${row.active ? "info" : "warning"}`}
                >
                  {row.active ? "По расписанию" : "Приостановлено"}
                </span>{" "}
                · Следующая дата: {date(row.nextDate)} · каждые{" "}
                {row.intervalCount}{" "}
                {
                  { days: "дн.", weeks: "нед.", months: "мес.", years: "г." }[
                    row.recurrence as string
                  ]
                }
              </p>
              <Button
                variant="text"
                type="button"
                className="text-button"
                onClick={() => onUnit(row.unitId)}
              >
                Помещение {unitName(row.unitId)}
              </Button>
              <p>
                Ответственный:{" "}
                {data.users.find((u) => u.id === row.responsibleId)?.fullName ||
                  "Не назначен"}
              </p>
              <ol>
                {row.checklist?.map((line: string, i: number) => (
                  <li key={i}>{line}</li>
                ))}
              </ol>
              {row.instructions && (
                <section aria-label="Инструкция">
                  <h3>Инструкция</h3>
                  <p className="maintenance-plan-instruction">
                    {row.instructions}
                  </p>
                </section>
              )}
              <Disclosure
                title={
                  <>
                    {" "}
                    Задания и история выполнения (
                    {
                      tickets.filter((t) => t.maintenancePlanId === row.id)
                        .length
                    }
                    ){" "}
                  </>
                }
              >
                {tickets
                  .filter((t) => t.maintenancePlanId === row.id)
                  .map((t) => (
                    <Button
                      variant="plain"
                      type="button"
                      className="mvp-list-button"
                      key={t.id}
                      onClick={() => onTicket(t.id)}
                    >
                      {t.title} · {statusNames[t.status]}
                    </Button>
                  ))}
              </Disclosure>
            </>
          )}
          {tab === "services" && (
            <>
              <dl className="maintenance-plan-facts">
                <div><dt>Код услуги</dt><dd>{row.code || "Не назначен"}</dd></div>
                <div><dt>Единица измерения</dt><dd>{serviceUnitLabel(row.unit)}</dd></div>
                <div><dt>Родительская услуга</dt><dd>{row.parentId ? serviceLabel(data.services.find(service => service.id === row.parentId) ?? { id: row.parentId, name: "Недоступна" }) : "Нет"}</dd></div>
              </dl>
              <span className="status-pill">
                {row.paid ? "Платная" : "Бесплатная"} ·{" "}
                {row.active ? "Доступна" : "Архив"}
              </span>
              <p>
                {row.paid ? `Базовая цена ${currency(row.basePrice)} · ` : ""}
                Тариф работ: {currency(row.hourlyRate)} / ч
              </p>
              <p>{specialtyNames[row.specialty]}</p>
              <p className="preserve-lines">{row.description}</p>
            </>
          )}
          {tab === "meters" && (
            <>
              <p>
                {resourceNames[row.resource]} ·{" "}
                {row.scope === "common"
                  ? "Общедомовой / МОП"
                  : `Помещение ${unitName(row.unitId)}`}{" "}
                · № {row.serialNumber || "—"}
              </p>
              <p>
                Тариф {currency(row.tariff)} · Ответственный:{" "}
                {data.users.find((u) => u.id === row.responsibleId)?.fullName ||
                  "Не назначен"}
              </p>
                <p>Коэффициент {row.coefficient??1} · Разрядность {row.digits??12}, дробных знаков {row.decimalPlaces??10}{row.commissionedOn?` · Введён ${calendarDate(row.commissionedOn).toLocaleDateString("ru-RU")}`:""}</p>
              <p>Единица измерения: {meterMeasurementLabel(row.measurementUnit)}</p>
              <Button
                variant="secondary"
                type="button"
                className="secondary-button"
                disabled={!row.active}
                onClick={() => {
                  setReadingMeter(row.id);
                }}
              >
                Внести показания
              </Button>
              <Disclosure title="История показаний">
                {data.readings
                  .filter((r) => r.meterId === row.id)
                  .sort((a, b) => b.period.localeCompare(a.period))
                  .map((r) => (
                    <div className="reading-row" key={r.id}>
                      <strong>
                        {r.period}: {r.previous} → {r.value} · расход{" "}
                        {r.consumption}
                        {typeof r.amount === "number" && Number.isFinite(r.amount) && (
                          <> · {currency(r.amount)}</>
                        )}
                      </strong>
                      {hasKnownReadingTariff(r.tariff, r.accountingOwned) && (
                        <p>Тариф на момент ввода: {currency(r.tariff)}</p>
                      )}
                      {Array.isArray(r.allocations) && r.allocations.map((a: Row, i: number) => (
                        <p key={i}>
                          {overview.tenants?.find((t) => t.id === a.tenantId)
                            ?.name || "Арендатор"}{" "}
                          · {unitName(a.unitId)} · {currency(a.amount)} (
                          {(a.share * 100).toFixed(1)}%)
                        </p>
                      ))}
                      {r.unallocated > 0 && (
                        <p>
                          Не распределено: {currency(r.unallocated)} — нет
                          действующих договоров.
                        </p>
                      )}
                    </div>
                  ))}
              </Disclosure>
            </>
          )}
          {tab === "news" && (
            <>
              <span className={`status-pill status-pill--${row.tone}`}>
                {row.published ? "Опубликовано" : "Черновик"} ·{" "}
                {row.audience === "all"
                  ? "Всем"
                  : row.audience === "staff"
                    ? "Сотрудникам"
                    : "Арендаторам"}
              </span>
              <p className="preserve-lines">{row.content}</p>
              <small>
                {date(row.createdAt)}
                {row.expiresAt ? ` · до ${date(row.expiresAt)}` : ""}
              </small>
            </>
          )}
          {tab === "expenses" && (
            <><p>
              {date(row.date)} · {row.category} ·{" "}
              <strong>{currency(row.amount)}</strong>
            </p><dl className="maintenance-plan-facts">
              <div><dt>Услуга</dt><dd>{row.serviceId ? serviceLabel(data.services.find(service => service.id === row.serviceId) ?? { id: row.serviceId, name: "Недоступна" }) : "Без распределения"}</dd></div>
              <div><dt>Статья затрат</dt><dd>{row.costArticle || "Не указана"}</dd></div>
              <div><dt>Месяц учёта</dt><dd>{row.period ? new Date(`${row.period}-01T12:00:00`).toLocaleDateString("ru-RU", { month: "long", year: "numeric" }) : "Не указан"}</dd></div>
            </dl></>
          )}
          {tab === "users" && (
            <>
              <p>
                {row.email || "Без email"} · {row.phone || "Без телефона"}
              </p>
              <p>
                {roleNames[row.role]}
                {row.specialty
                  ? ` · ${specialtyNames[row.specialty]}`
                  : ""} · {row.isActive ? "Активен" : "Заблокирован"}
              </p>
              <small>Последний вход: {date(row.lastLoginAt)}</small>
              {row.phone && row.isActive && (
                <BotLinkPanel token={token} userId={row.id} />
              )}
            </>
          )}
          {tab === "audit" && (
            <AuditEventDetails event={{id:row.id,actorName:String(row.actorName??''),action:String(row.action??''),entityType:String(row.entityType??''),entityId:String(row.entityId??''),createdAt:String(row.createdAt),changes:row.changes}}/>
          )}
        </>
      )}
    </article>
  );
}
