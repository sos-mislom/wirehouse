import { DismissibleMessage } from "../../ui";
import { Button, Checkbox, Field, Input, Select } from "../../ui";
import { date, resourceNames, roleNames, specialtyNames, tabs } from "./shared";
import { BotLinkPanel } from "../../MessengerButtons";
import {deliveredDraftChanged,type OperationsModel} from "./useOperationsModel";
import {
  permissionLabels,
  rolePermissions,
  hasPermission,
} from "../../../../../packages/contracts/src/permissions";
import { TemplateSelect } from "../platform/TemplateSelect";
import { MeterAccountField } from "./MeterAccountField";
import { MaintenanceTeamSelect } from "../business/MaintenanceTeamSelect";
import { SidePanel } from "../../ui/SidePanel";
import { useId, useState } from "react";
import { AnnouncementAudience } from './AnnouncementAudience';
import {EquipmentLocationFields} from './EquipmentLocationFields';
import {QUEUED_MESSAGE} from '../../platform/outbox';
import { serviceLabel, serviceParentCandidates, serviceUnitLabels } from "./service-catalog";
import "./service-catalog.css";
import { localDay } from "../../shared/calendar";
export function OperationEditor({ model }: { model: OperationsModel }) {
  const formId = useId();
  const [initialDraft] = useState(() => JSON.stringify(model.draft));
  const [assignedServiceCode] = useState(() => model.draft?.id ? model.draft.code : null);
  const {
    draft,
    tab,
    save,
    input,
    select,
    user,
    overview,
    check,
    setDraft,
    units,
    workers,
    area,
    setError,
    change,
    data,
    busy,
  } = model;
  if (!draft) return null;
  const toggle = tab === "plans" && draft.confirmScheduleChange;
  const toggleLabel = draft.active ? "Включить график" : "Приостановить график";
  return (
    <SidePanel
      title={toggle ? toggleLabel : tab === "users" && draft.id ? model.data.users.find((u) => u.id === draft.id)?.fullName || "Пользователь" : `${draft.id ? "Редактирование" : "Новая запись"} · ${tabs[tab]}`}
      description={model.notice===QUEUED_MESSAGE?'Ожидает связи':undefined}
      onClose={() => setDraft(null)}
      busy={busy}
      dirty={JSON.stringify(draft) !== initialDraft}
      footer={
        <div className="mvp-actions">
          <Button
            variant="primary"
            className="primary-button"
            form={formId}
            type="submit"
            disabled={busy}
          >
            {busy
              ? "Сохраняем…"
              : tab === "meters" && !draft.id && draft.takeReading
                ? "Добавить и передать"
                : tab==='news' && draft.sendNow ? 'Опубликовать и отправить'
                : toggle ? toggleLabel : "Сохранить"}
          </Button>
          <Button
            variant="secondary"
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => setDraft(null)}
          >
            Отмена
          </Button>
        </div>
      }
    >
      {model.notice === QUEUED_MESSAGE && (
        <DismissibleMessage message="Сохранено на телефоне. Отправится при подключении." className="notice" role="status" />
      )}
      {model.notice===deliveredDraftChanged&&<DismissibleMessage message={deliveredDraftChanged} className="notice" role="status" />}
      {model.error && (
        <DismissibleMessage message={model.error} className="notice notice--error" role="alert" />
      )}
      <form id={formId} className="form-grid operation-editor-form" onSubmit={save}>
        {toggle ? (
          <div className="form-wide">
            <strong>{draft.name}</strong>
            {draft.active ? (
              <>
                <p>{draft.leadDays ? `Заявки будут создаваться за ${draft.leadDays} дн. до выполнения.` : "Заявки будут создаваться в день выполнения."} Уже выданные задания сохранятся.</p>
                <label>
                  <span>Следующее выполнение</span>
                  <Input required type="date" value={draft.nextDate} min={localDay()} max={draft.endDate || undefined}
                    onChange={event => change("nextDate", event.target.value)} />
                </label>
                {draft.nextDate < localDay() && <p>Выберите новую дату, чтобы не создавать заявки за прошлые дни.</p>}
              </>
            ) : <p>Новые заявки создаваться не будут. Уже выданные задания сохранятся. Следующая дата по плану — {date(draft.nextDate)}.</p>}
          </div>
        ) : tab === "users" ? (
          <>
            {input("fullName", "Имя", "text", true)}
            {input("email", "Email", "email", draft.role !== "tenant")}
            {input("phone", "Телефон")}
            {input(
              "password",
              "Новый пароль",
              "password",
              false,
              "Оставьте пустым, чтобы сохранить пароль; новый — от 10 символов.",
            )}
            {draft.id === user.id || !hasPermission(user, "permissions.manage") || draft.role === "tenant" ? (
              <Field label="Роль">{props => <Input {...props} value={roleNames[draft.role]} readOnly />}</Field>
            ) : select(
              "role",
              "Роль",
              user.role === "admin"
                  ? {
                      admin: "Администратор",
                      manager: "Менеджер",
                      worker: "Исполнитель",
                    }
                  : { worker: "Исполнитель" },
              true,
            )}
            {!["admin", "tenant"].includes(draft.role) &&
              select(
                "propertyId",
                "Объект",
                Object.fromEntries(
                  overview.properties.map((p) => [p.id, p.name]),
                ),
                true,
              )}
            {draft.role !== "tenant" &&
              select("specialty", "Специализация", specialtyNames)}
            <div className="form-wide">
              <Checkbox checked={Boolean(draft.isActive)} disabled={draft.id === user.id}
                onChange={event => change("isActive", event.target.checked)}>Учётная запись активна</Checkbox>
            </div>
            {hasPermission(user, "permissions.manage") &&
              draft.id !== user.id && (
                <fieldset className="platform-permissions">
                  <legend>Права доступа</legend>
                  {(rolePermissions[draft.role] ?? []).map((p) => (
                    <Checkbox
                      key={p}
                      checked={(
                        draft.permissions ?? rolePermissions[draft.role]
                      ).includes(p)}
                      onChange={(e) =>
                        change(
                          "permissions",
                          e.target.checked
                            ? [
                                ...(draft.permissions ??
                                  rolePermissions[draft.role]),
                                p,
                              ]
                            : (
                                draft.permissions ?? rolePermissions[draft.role]
                              ).filter((v: string) => v !== p),
                        )
                      }
                    >
                      {permissionLabels[p]}
                    </Checkbox>
                  ))}
                </fieldset>
              )}
          </>
        ) : (
          <>
            {input("name", "Название", "text", true)}
            <label>
              <span>Объект *</span>
              <Select
                required
                disabled={Boolean(draft.id)}
                value={draft.propertyId}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    propertyId: event.target.value,
                    unitId: "",
                    systemId:null,zoneId:null,
                    equipmentId: "",
                    responsibleId: "",
                    ...(tab === "plans" ? { responsibleTeamId: "", serviceId: null, templateId: null, templateVersion: null } : {}),
                    ...(tab === "services" ? { parentId: null } : {}),
                    ...(tab === "expenses" ? { serviceId: null } : {}),
                  })
                }
              >
                {overview.properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            {["equipment", "plans", "meters"].includes(tab) && (
              <>
                {tab==='equipment'?<EquipmentLocationFields model={model}/>:select(
                  "unitId",
                  tab === "meters" && draft.scope === "common"
                    ? "Помещение установки (необязательно)"
                    : "Помещение",
                  units,
                  tab !== "meters" || draft.scope === "individual",
                )}
                {select("responsibleId", "Ответственный", workers)}
              </>
            )}
            {tab === "equipment" && (
              <>
                {input("type", "Тип оборудования", "text", true)}
                {input("serialNumber", "Инвентарный / серийный номер")}
                {input("cost", "Стоимость, ₽", "number")}
                {input("warrantyUntil", "Гарантия до", "date")}
                {select(
                  "status",
                  "Состояние",
                  {
                    active: "В эксплуатации",
                    maintenance: "На обслуживании",
                    retired: "Списано",
                  },
                  true,
                )}
                {input("photoUrl", "Фотография (HTTPS)")}
                {area("specifications", "Технические характеристики")}
                <label>
                  <span>Загрузить фото (до 2 МБ)</span>
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 2 * 1024 * 1024) {
                        setError("Фото должно быть не больше 2 МБ");
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = () => change("photoUrl", reader.result);
                      reader.readAsDataURL(file);
                    }}
                  />
                </label>
              </>
            )}
            {tab === "plans" && (
              <>
                <Field label="Услуга ППР">
                  {props => <Select {...props} value={draft.serviceId ?? ""} onChange={event => change("serviceId", event.target.value)}>
                    <option value="">Без услуги</option>
                    {data.services.filter(service => service.propertyId === draft.propertyId && (service.active || service.id === draft.serviceId)).map(service => <option key={service.id} value={service.id}>{serviceLabel(service)}</option>)}
                  </Select>}
                </Field>
                {input("planYear", "Год плана", "number", true)}
                {input("quantity", "Количество / объем работы", "number", true)}
                <MaintenanceTeamSelect
                  token={model.token}
                  propertyId={draft.propertyId}
                  value={draft.responsibleTeamId || ""}
                  onChange={(value) =>
                    setDraft({
                      ...draft,
                      responsibleTeamId: value,
                      responsibleId: "",
                    })
                  }
                />
                <TemplateSelect
                  token={model.token}
                  propertyId={draft.propertyId}
                  value={draft.templateId ?? ""}
                  onSelect={(template) =>
                    setDraft({
                      ...draft,
                      templateId: template?.id ?? null,
                      templateVersion: template?.version ?? null,
                      ...(template
                        ? {
                            checklist: template.checklist!.join("\n"),
                            instructions: template.instructions,
                          }
                        : {}),
                    })
                  }
                />
                {select(
                  "equipmentId",
                  "Оборудование",
                  Object.fromEntries(
                    data.equipment
                      .filter(
                        (e) =>
                          (e.unitId === draft.unitId||e.servedUnitIds?.includes(draft.unitId)) && e.status !== "retired",
                      )
                      .map((e) => [e.id, e.name || ""]),
                  ),
                )}
                {input("nextDate", "Следующее выполнение", "date", true)}
                {select(
                  "recurrence",
                  "Повторение",
                  {
                    days: "Дни",
                    weeks: "Недели",
                    months: "Месяцы",
                    years: "Годы",
                  },
                  true,
                )}
                {input("intervalCount", "Каждые N периодов", "number", true)}
                {input("leadDays", "Создавать за, дней", "number", true)}
                {input("endDate", "Последняя дата графика", "date")}
                {area("checklist", "Чек-лист: один пункт на строку", true)}
                {area("instructions", "Инструкция")}
                {input("normHours", "Норматив времени, ч", "number")}
                {input("qualification", "Требуемая квалификация")}
                {area("materials", "Материалы / спецификация")}
                {check("active", "Генерировать заявки автоматически")}
              </>
            )}
            {tab === "services" && (
              <>
                <Field label="Код услуги" hint={assignedServiceCode ? undefined : "После сохранения код нельзя изменить."}>
                  {props => <Input {...props} value={draft.code ?? ""} readOnly={Boolean(assignedServiceCode)} maxLength={64}
                    pattern={"[A-Za-z0-9][A-Za-z0-9._:\\-]{0,63}"}
                    title="Латинские буквы, цифры, точка, дефис, двоеточие и подчёркивание"
                    onChange={event => change("code", event.target.value)} />}
                </Field>
                <Field label="Родительская услуга">
                  {props => <Select {...props} value={draft.parentId ?? ""} onChange={event => change("parentId", event.target.value)}>
                    <option value="">Без родительской услуги</option>
                    {serviceParentCandidates(data.services, draft.propertyId, draft.id).map(service => <option key={service.id} value={service.id}>{serviceLabel(service)}</option>)}
                  </Select>}
                </Field>
                <Field label="Единица измерения">
                  {props => <Select {...props} value={draft.unit ?? ""} onChange={event => change("unit", event.target.value)}>
                    <option value="">Не указана</option>
                    {Object.entries(serviceUnitLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>}
                </Field>
                {check("paid", "Платная услуга")}
                {input("basePrice", "Базовая цена, ₽", "number")}
                {input("hourlyRate", "Тариф часа, ₽", "number")}
                {select("specialty", "Специализация", specialtyNames)}
                {area("description", "Состав услуги и правила обработки")}
                {check("active", "Доступна в каталоге")}
                <p className="field-hint">
                  Стоимость работ = часы × тариф + ТМЦ. Для платных услуг к
                  оплате добавляется базовая цена; для бесплатных ведётся только
                  внутренний учёт затрат.
                </p>
              </>
            )}
            {tab === "meters" && (
              <>
                {select(
                  "scope",
                  "Назначение",
                  {
                    individual: "Индивидуальный",
                    common: "Общедомовой / МОП",
                  },
                  true,
                )}
                {select("resource", "Ресурс", resourceNames, true)}
                {input("serialNumber", "Заводской номер")}
                {input("tariff", "Тариф за единицу, ₽", "number", true)}
                {input("initialValue", "Начальное показание", "number", true)}
                 {input("commissionedOn","Введён в эксплуатацию","date")}
                 <label>Коэффициент<Input type="number" min="0.0000000001" step="any" value={draft.coefficient??1} disabled={Boolean(draft.sourceId||draft.accountId)} onChange={(e)=>change("coefficient",e.target.value)}/></label>
                 {input("digits","Цифр до запятой","number",true)}
                 {input("decimalPlaces","Знаков после запятой","number",true)}
                 {input("maxConsumption","Порог расхода за период","number")}
                {check("active", "Принимать показания")}
                {!draft.id && draft.scope === "individual" && (
                  <MeterAccountField
                    token={model.token}
                    unitId={draft.unitId || ""}
                    value={draft.accountId || ""}
                    onChange={(value) => change("accountId", value)}
                  />
                )}
                {!draft.id && check("takeReading", "Передать первое показание")}
                <p className="field-hint">
                  {draft.accountId
                    ? "Начисления и оплаты ведутся в 1С. Сайт передаёт принятое показание и сохраняет историю проверки."
                    : draft.scope === "common"
                      ? "Общедомовой расход распределяется по площади и дням аренды. Изменение тарифа действует на новые показания."
                      : "Укажите значение, от которого начнётся история этого прибора. После принятия показаний начальное значение изменить нельзя."}
                </p>
              </>
            )}
            {tab === "news" && (
              <>
                {select(
                  "audience",
                  "Кому показывать",
                  {
                    all: "Всем",
                    staff: "Сотрудникам",
                    tenants: "Арендаторам",
                  },
                  true,
                )}
                {select(
                  "tone",
                  "Важность",
                  {
                    info: "Информация",
                    warning: "Требует внимания",
                    critical: "Критично",
                    success: "Успешно",
                  },
                  true,
                )}
                {input("expiresAt", "Показывать до", "date")}
                {area("content", "Текст объявления", true)}
                {check("published", "Показывать в объявлениях")}
                <AnnouncementAudience token={model.token} draft={draft} setDraft={setDraft} busy={busy}/>
              </>
            )}
            {tab === "expenses" && (
              <>
                {input("date", "Дата расхода", "date", true)}
                {input("amount", "Сумма, ₽", "number", true)}
                {input("category", "Категория")}
                <Field label="Услуга">
                  {props => <Select {...props} value={draft.serviceId ?? ""} onChange={event => change("serviceId", event.target.value)}>
                    <option value="">Без распределения по услуге</option>
                    {data.services.filter(service => service.propertyId === draft.propertyId && (service.active || service.id === draft.serviceId)).map(service => <option key={service.id} value={service.id}>{serviceLabel(service)}</option>)}
                  </Select>}
                </Field>
                <label><span>Статья затрат</span><Input maxLength={300} value={draft.costArticle ?? ""} onChange={event => change("costArticle", event.target.value)} /></label>
                {input("period", "Месяц учёта", "month")}
                <p className="field-hint">
                  Расход попадёт в расчёт чистого операционного дохода на
                  дашборде. Вносите сюда все расходы, включая затраты по
                  заявкам, один раз.
                </p>
              </>
            )}
          </>
        )}
      </form>
      {tab === "users" && draft.id && (
        <div className="operation-account-details">
          <small>Последний вход: {date(draft.lastLoginAt)}</small>
          {model.data.users.some(u => u.id === draft.id && u.phone && u.isActive) && (
            <BotLinkPanel token={model.token} userId={draft.id} />
          )}
        </div>
      )}
    </SidePanel>
  );
}
