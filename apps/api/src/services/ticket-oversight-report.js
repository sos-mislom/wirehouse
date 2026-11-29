import ExcelJS from "./exceljs.js";
const labels = {
  text: "Текст",
  number: "Число",
  date: "Дата",
  boolean: "Да / нет",
  choice: "Список",
};
import {ticketSourceLabels} from '../../../../packages/contracts/src/ticket-sources.ts';
const statusTitles={new:'Новая',accepted:'Принята',in_progress:'В работе',completed:'Выполнена',closed:'Закрыта',rejected:'Отменена',waiting_tenant:'Ожидает арендатора',deferred:'Отложена',resolved:'Решена'};
export async function ticketOversightFile(report) {
  const workbook = new ExcelJS.Workbook(),
    sheet = workbook.addWorksheet("Сроки заявок"),
    fields = new Map();
  for (const row of report.items)
    for (const definition of row.fieldDefinitions)
      fields.set(definition.key + ":" + definition.type, definition);
  const custom = [...fields.entries()];
  sheet.columns = [
    { header: "Номер", key: "number", width: 20 },
    { header: "Тема", key: "title", width: 45 },
    { header: "Объект", key: "propertyName", width: 30 },
    { header: "Помещение", key: "unitNumber", width: 16 },
    { header: "Оборудование", key: "equipmentName", width: 30 },
    { header: "Тип обращения", key: "ticketTypeTitle", width: 30 },
    {header:'Источник',key:'sourceLabel',width:24},
    {header:'Статус',key:'statusLabel',width:24},
    { header: "Служба", key: "teamName", width: 25 },
    { header: "Исполнитель", key: "assignedToName", width: 28 },
    { header: "Создана", key: "createdAt", width: 25 },
    { header: "Реакция до", key: "reactionDue", width: 25 },
    { header: "Первый ответ", key: "responded", width: 25 },
    { header: "Просрочка реакции, мин", key: "reactionOverdue", width: 25 },
    { header: "Выполнение до", key: "completionDue", width: 25 },
    { header: "Результат передан", key: "completed", width: 25 },
    {
      header: "Просрочка выполнения, мин",
      key: "completionOverdue",
      width: 29,
    },
    { header: "Причина паузы", key: "pauseReason", width: 35 },
    { header: "Изменения срока и причины", key: "history", width: 65 },
    ...custom.map(([key, field]) => ({
      header: field.title + " · " + labels[field.type],
      key,
      width: 28,
    })),
  ];
  for (const row of report.items) {
    const values = {
      ...row,
      sourceLabel:ticketSourceLabels[row.sourceChannel??'web']??'Другой источник',statusLabel:statusTitles[row.status]??row.status,
      reactionDue: row.sla.reaction?.dueAt ?? "Не отслеживалась",
      responded: row.sla.reaction?.finishedAt ?? null,
      reactionOverdue: row.sla.reaction?.overdueMinutes ?? null,
      completionDue: row.sla.completion.dueAt,
      completed: row.sla.completion.finishedAt,
      completionOverdue: row.sla.completion.overdueMinutes,
      pauseReason: row.sla.pauseReason,
      history: row.history
        .map(
          (event) =>
            `${event.createdAt} · ${event.actorName ?? "Система"} · ${event.reason ?? "—"}`,
        )
        .join("\n"),
    };
    for (const [key, field] of custom)
      values[key] = row.fieldDefinitions.some(
        (definition) =>
          definition.key === field.key && definition.type === field.type,
      )
        ? (row.customFields[field.key] ?? null)
        : null;
    sheet.addRow(values);
  }
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: sheet.rowCount, column: sheet.columnCount },
  };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  const repeats = workbook.addWorksheet("Повторные обращения");
  repeats.columns = [
    { header: "Помещение", key: "unit", width: 20 },
    { header: "Оборудование", key: "equipment", width: 30 },
    { header: "Тип обращения", key: "type", width: 30 },
    { header: "Количество", key: "count", width: 15 },
    { header: "Заявки", key: "tickets", width: 60 },
    { header: "Группировка", key: "by", width: 25 },
    { header: "Группа", key: "label", width: 40 },
  ];
  for (const group of report.repeats) {
    const members=report.items.filter(row=>group.ticketIds.includes(row.id));
    repeats.addRow({
      by: {
        unit: "По помещению",
        equipment: "По оборудованию",
        category: "По категории",
      }[group.by],
      label: group.label,
      unit: [...new Set(members.map(row=>`${row.propertyName} · ${row.unitNumber}`))].join(", "),
      equipment: [...new Set(members.map(row=>row.equipmentName).filter(Boolean))].join(", ")||"—",
      type: [...new Set(members.map(row=>row.ticketTypeTitle))].join(", "),
      count: group.count,
      tickets: group.ticketIds
        .map((id) => report.items.find((row) => row.id === id)?.number ?? id)
        .join(", "),
    });
  }
  repeats.getRow(1).font = { bold: true };
  const summary=workbook.addWorksheet('Сводка');summary.columns=[{header:'Группировка',key:'dimension',width:24},{header:'Группа',key:'label',width:40},{header:'Всего',key:'total',width:12},{header:'Новые',key:'new',width:12},{header:'В работе',key:'inProgress',width:12},{header:'Выполнено',key:'completed',width:14},{header:'Просрочено',key:'overdue',width:14}];
  const dimensionLabels={property:'Объект',type:'Тип обращения',status:'Статус',source:'Источник',team:'Служба',assignee:'Исполнитель'};
  for(const[dimension,groups]of Object.entries(report.groups??{}))for(const group of groups)summary.addRow({...group,dimension:dimensionLabels[dimension]});summary.getRow(1).font={bold:true};summary.views=[{state:'frozen',ySplit:1}];
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
