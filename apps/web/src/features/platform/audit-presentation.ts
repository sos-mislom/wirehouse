import type { AuditEvent } from "../../../../../packages/contracts/src/registry";
import { permissionLabels } from "../../../../../packages/contracts/src/permissions";

const fields: Record<string, string> = {
  full_name: "Имя", fullName: "Имя", name: "Название", title: "Тема", email: "Почта", phone: "Телефон", role: "Роль", is_active: "Действует", isActive: "Действует",
  status: "Статус", state: "Этап", stage: "Стадия договора", permissions: "Разрешения", specialty: "Специализация", number: "Номер", description: "Описание", address: "Адрес", area: "Площадь", totalArea: "Общая площадь", rentableArea: "Арендуемая площадь",
  amount: "Сумма", total: "Итоговая сумма", paid: "Платная работа", price: "Цена", quantity: "Количество", unit: "Единица измерения", reason: "Основание", comment: "Комментарий", message: "Сообщение", decision: "Решение", action: "Действие",
  validFrom: "Доступ с", validTo: "Доступ до", retainHistory: "Просмотр истории", revokedAt: "Доступ отозван", start_date: "Начало договора", end_date: "Окончание договора", rate_per_sqm: "Ставка аренды", contract_number: "Номер договора",
  startDate: "Начало договора", endDate: "Окончание договора", contractNumber: "Номер договора", ratePerSqm: "Ставка аренды", deposit: "Обеспечительный платёж", indexationPct: "Индексация", floor: "Этаж", building: "Корпус", entrance: "Подъезд",
  requireBeforePhoto: "Фото до работ обязательно", requireAfterPhoto: "Фото результата обязательно", approvalBy: "Согласовал", acceptanceBy: "Принял", value: "Показание", previous: "Предыдущее показание", consumption: "Расход", coefficient: "Коэффициент", tariff: "Тариф", active: "Действует",
  resource: "Ресурс", scope: "Область", serialNumber: "Заводской номер", initialValue: "Начальное показание", commissionedOn: "Ввод в эксплуатацию", digits: "Разрядность", decimalPlaces: "Знаков после запятой", maxConsumption: "Максимальный расход",
  date: "Дата", nextRun: "Следующий срок", nextDate: "Следующий срок", dueDate: "Срок", scheduledFor: "Плановая дата", startedAt: "Начало работ", pausedAt: "Приостановлено", completedAt: "Работы завершены", closedAt: "Закрыто", reviewedAt: "Проверено",
  deadlineAt: "Срок выполнения", beforeDueAt: "Прежний срок", afterDueAt: "Новый срок", dueAt: "Срок выполнения", priority: "Приоритет", category: "Категория", sourceChannel: "Как поступило", audience: "Кому доступно", businessRole: "Роль",
  period: "Период", opening: "Входящий остаток", charged: "Начислено", closing: "Исходящий остаток", accountNumber: "Лицевой счёт", beforePhotoDocumentId: "Фото до работ", afterPhotoDocumentId: "Фото результата", previousPhotoDocumentId: "Прежняя фотография", photoDocumentId: "Фотография",
  version: "Версия", issuedOn: "Дата документа", originalFileName: "Имя файла", fileName: "Имя файла", propertyName: "Объект", unitNumber: "Помещение", tenantName: "Контрагент", assignedToName: "Исполнитель", teamName: "Служба",
};
const terms: Record<string, string> = {
  admin: "Администратор", manager: "Управляющий", worker: "Исполнитель", tenant: "Арендатор", owner: "Собственник", active: "Действует", closed: "Закрыто", pending: "В очереди", applied: "Обработано", failed: "Ошибка",
  registered: "Зарегистрирована", assigned: "Исполнитель назначен", awaiting_approval: "Ожидает согласования", in_progress: "В работе", paused: "Приостановлена", awaiting_acceptance: "Ожидает приёмки", accepted: "Принято", rejected: "Отклонено",
  draft: "Черновик", submitted: "На согласовании", approved: "Утверждено", acted: "Акт выпущен", internal: "Только сотрудники", client: "Сотрудники и арендатор", electricity: "Электроэнергия", water: "Вода", heating: "Тепло",
  individual: "Индивидуальный", common: "Общий", low: "Низкий", medium: "Обычный", high: "Высокий", urgent: "Срочный", phone: "Телефон", email: "Почта", messenger: "Мессенджер", in_person: "Личное обращение", web: "Сайт", mobile: "Приложение",
};
const entities: Record<string,string>={user:"Пользователь",users:"Пользователь",ticket:"Заявка",tickets:"Заявка",ticket_comments:"Сообщение заявки",ticket_workflows:"Работа по заявке",ticket_decisions:"Решение по заявке",meter:"Прибор учёта",meters:"Прибор учёта",equipment:"Оборудование",units:"Помещение",properties:"Объект",leases:"Договор",tenants:"Контрагент",estimates:"Смета",service_acts:"Акт",personal_accounts:"Лицевой счёт",account_statements:"Начисления",user_assignments:"Доступ",entity_documents:"Документ",document_links:"Связь документа",reading_submissions:"Показание",resource_readings:"Принятое показание",maintenance_plans:"График ППР",maintenance_changes:"Исполнение ППР",maintenance_tasks:"Задание ППР",accounting_sources:"Учётная система",engineering_systems:"Инженерная система",engineering_zones:"Зона объекта",notification_preferences:"Настройки уведомлений"};
const actions:Record<string,string>={created:"Создано",updated:"Изменено",deleted:"Удалено",user_updated:"Пользователь изменён",reading_added:"Добавлено показание",reading_photo_corrected:"Уточнена фотография показания",meter_registration_queued:"Прибор отправлен в 1С",work_logged:"Учтены работы",ticket_created:"Заявка создана",ticket_updated:"Заявка изменена",ticket_comment_added:"Добавлено сообщение",deadline_changed:"Перенесён срок",ticket_deadline_changed:"Перенесён срок",access_revoked:"Доступ отозван",assignment_revoked:"Доступ отозван"};
export const auditEntityLabel=(value:string)=>entities[value]??"Запись";
export const auditActionLabel=(value:string)=>actions[value]??"Изменение";
const object=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function auditDisplayValue(value:unknown,key:string):string{
 if(value===null||value===undefined||value==='')return'—';
 if(typeof value==='boolean')return value?'Да':'Нет';
 if(Array.isArray(value))return value.every(item=>typeof item==='string')?value.map(item=>key==='permissions'?(permissionLabels as Record<string,string>)[item]??'Разрешение':terms[item]??item).join(', '):`Записей: ${value.length}`;
 if(typeof value==='object')return'Состав изменён';
 const text=String(value);if(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(text))return'Связанная запись';
 if(/At$/.test(key)&&/^\d{4}-\d{2}-\d{2}T/.test(text)&&Number.isFinite(Date.parse(text)))return new Date(text).toLocaleString('ru-RU');
 return terms[text]??text;
}
export function auditPresentation(event:AuditEvent){
 const changes=object(event.changes),before=object(changes.before),after=object(changes.after);
 const paired=Object.hasOwn(changes,'before')||Object.hasOwn(changes,'after');
 const keys=paired?[...new Set([...Object.keys(before),...Object.keys(after)])].filter(key=>fields[key]&&!equal(before[key],after[key])):Object.keys(changes).filter(key=>fields[key]);
 const items=keys.map(key=>({key,label:fields[key],before:paired?before[key]:undefined,after:paired?after[key]:changes[key]}));
 // Only business fields from the already-authorized API event are projected.
 // Unknown keys, provider bodies, credentials and unrelated database fields are never copied.
 return{paired,items,download:{author:event.actorName||'Система',occurredAt:event.createdAt,action:auditActionLabel(event.action),entity:auditEntityLabel(event.entityType),changes:items.map(item=>({field:item.label,...(paired?{before:auditDisplayValue(item.before,item.key)}:{}),after:auditDisplayValue(item.after,item.key)}))}};
}
