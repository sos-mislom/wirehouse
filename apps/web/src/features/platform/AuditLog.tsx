import { useEffect, useState } from "react";
import { AuditEventDetails } from "./AuditEventDetails";
import type { AuditEvent } from "../../../../../packages/contracts/src/registry";
import { IconButton } from "../../ui";
import { ActionIcon } from "../business/ActionIcon";
import { Feedback } from "../business/shared";
import { Register } from "../business/Register";
import { usePagedResource } from "../business/usePagedResource";
import { auditActionLabel, auditEntityLabel } from "./audit-presentation";
const entities: Record<string, string> = {
  user: "Пользователь",
  ticket: "Заявка",
  meter: "Прибор учета",
  meters: "Прибор учёта",
  equipment: "Оборудование",
  users: "Пользователь",
  tickets: "Заявка",
  units: "Помещение",
  properties: "Объект",
  leases: "Договор",
  tenants: "Арендатор",
  estimates: "Смета",
  service_acts: "Акт",
  personal_accounts: "Лицевой счет",
  user_assignments: "Доступ",
  entity_documents: "Документ",
  reading_submissions: "Показание",
  maintenance_plans: "График ППР",
  maintenance_changes: "Исполнение ППР",
  accounting_sources: "Источник учета",
};
const actions: Record<string, string> = {
  user_updated: "Пользователь изменён",
  reading_added: "Добавлено показание",
  reading_photo_corrected: "Уточнена фотография показания",
  meter_registration_queued: "Прибор отправлен в 1С",
  work_logged: "Учтены работы",
  created: "Создано",
  updated: "Изменено",
  deleted: "Удалено",
};
export function AuditLog({ token }: { token: string }) {
  const resource = usePagedResource<AuditEvent>(
    token,
    "/api/audit",
    "Аудит изменений",
  );
  const [selected, setSelected] = useState("");
  const closeDetails = () => {
    document.getElementById("audit-trigger-" + selected)?.focus();
    setSelected("");
  };
  useEffect(
    () => setSelected(""),
    [resource.query, resource.offset, resource.limit],
  );
  return (
    <div className="business-stack">
      <Feedback error={resource.error} />
      <Register
        title="Аудит изменений"
        rows={resource.items}
        pagination={resource}
        selectedId={selected}
        onSelect={(r) => setSelected(selected === r.id ? "" : r.id)}
        details={{
          rowId: selected,
          render: (r) => <AuditEventDetails event={r} onClose={closeDetails} />,
        }}

        columns={[
          {
            key: "time",
            label: "Дата и время",
            render: (r) => new Date(r.createdAt).toLocaleString("ru-RU"),
          },
          {
            key: "actor",
            label: "Автор",
            render: (r) => r.actorName || "Система",
          },
          {
            key: "event",
            label: "Изменение",
            render: (r) => (
              <>
                {auditActionLabel(r.action)}
                <small>{auditEntityLabel(r.entityType)}</small>
              </>
            ),
          },
          {
            key: "details",
            label: "Подробности",
            render: (r) => (
              <IconButton
                label="Состав изменений"
                id={"audit-trigger-" + r.id}
                aria-expanded={selected === r.id}
                aria-controls={"audit-detail-" + r.id}
                onClick={() => setSelected(selected === r.id ? "" : r.id)}
              >
                <ActionIcon name="list" />
              </IconButton>
            ),
          },
        ]}
        empty="Событий по вашему запросу нет. Измените поиск."
      />
    </div>
  );
}
