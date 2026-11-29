import ExcelJS from "./exceljs.js";
import { maintenanceProgress } from "../domain/maintenance-progress.js";

const labels = {
  new: "Новая",
  accepted: "Принята",
  in_progress: "В работе",
  completed: "Выполнена",
  resolved: "Решена",
  closed: "Закрыта",
  rejected: "Отменена",
  deferred: "Отложена",
  waiting_tenant: "Ожидание",
};
export async function maintenanceReportFile(db, actor, filters = {}) {
  const report = maintenanceProgress(db, actor, filters);
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("План-факт");
  summary.addRow([
    "Период плановых дат",
    report.filters.from || "Без ограничения",
    report.filters.to || "Без ограничения",
  ]);
  summary.addRow([
    "Разрез",
    "Название",
    "План",
    "Выполнено",
    "Просрочено",
    "Перенесено",
    "Выполнение, %",
    "Факт, ч",
  ]);
  const row = (kind, item) => [
    kind,
    item.name || "Всего",
    item.planned,
    item.completed,
    item.overdue,
    item.rescheduled,
    item.completionPercent,
    item.actualHours,
  ];
  summary.addRow(row("Всего", report.summary));
  report.byProperty.forEach((item) => summary.addRow(row("Объект", item)));
  report.byTeam.forEach((item) => summary.addRow(row("Служба", item)));
  summary.getRow(2).font = { bold: true };
  const tasks = workbook.addWorksheet("Задания");
  tasks.addRow([
    "Номер",
    "Работа",
    "Объект",
    "Служба",
    "Оборудование",
    "Исполнитель",
    "Плановая дата",
    "Текущий срок",
    "Факт",
    "Статус",
    "Переносы",
    "Факт, ч",
  ]);
  for (const item of report.items)
    tasks.addRow([
      item.number,
      item.title,
      item.propertyName,
      item.teamName || "Без службы",
      item.equipmentName || "",
      item.assignedToName || "Не назначен",
      item.plannedOn,
      item.dueAt,
      item.completedAt || "",
      labels[item.status] || item.status,
      item.changes.filter((c) => c.toDate).length,
      item.actualHours,
    ]);
  tasks.getRow(1).font = { bold: true };
  tasks.views = [{ state: "frozen", ySplit: 1 }];
  for (const sheet of [summary, tasks])
    sheet.columns.forEach((column, index) => {
      column.width = index === 1 ? 48 : 24;
    });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
