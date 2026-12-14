import { useState } from "react";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { apiRequest } from "../../api/client";
import { useWorkspace } from "../../app/WorkspaceContext";
import { Button, IconButton, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { ActionIcon, Feedback, Register } from "../business/shared";
import { usePagedResource } from "../business/usePagedResource";
import { HandoverDetail } from "./HandoverDetail";
import { HandoverPlanForm } from "./HandoverPlanForm";
import {
  displayTime,
  statusLabels,
  type Inspection,
  type Summary,
} from "./model";
import "./handover.css";

export function HandoverWorkspace() {
  const { session, overview } = useWorkspace();
  const [status, setStatus] = useState(""),
    [selected, setSelected] = useState(""),
    [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const page = usePagedResource<Summary>(
    session.token,
    `/api/handovers?status=${encodeURIComponent(status)}`,
    "Осмотры помещений",
  );
  const writable =
    ["admin", "manager"].includes(session.user.role) &&
    hasPermission(session.user, "portfolio.write");
  async function create(body: object) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const { item } = await apiRequest<{ item: Inspection }>(
        "/api/handovers",
        { token: session.token, method: "POST", body },
      );
      setCreating(false);
      setSelected(item.id);
      page.reload();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="handover-workspace">
      <Feedback error={page.error} />
      {page.error && <Button onClick={page.reload}>Обновить список</Button>}
      <Register
        title="Осмотры помещений"
        rows={page.error ? [] : page.items}
        pagination={page}
        searchable={false}
        empty={session.user.role === "tenant"
          ? "Осмотров пока нет. Управляющая компания назначит осмотр при приёмке или возврате помещения и пришлёт уведомление."
          : writable
            ? "Осмотров пока нет. Назначьте осмотр кнопкой «+» при приёмке или возврате помещения."
            : "Осмотров пока нет."}
        onSelect={(row) => setSelected(row.id)}
        action={
          writable && (
            <IconButton
              label="Назначить осмотр"
              variant="primary"
              onClick={() => {
                setCreating(true);
                setError("");
              }}
            >
              <ActionIcon name="plus" />
            </IconButton>
          )
        }
        filtersActive={!!status}
        filters={
          <label>
            Этап
            <Select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                page.setOffset(0);
              }}
            >
              <option value="">Все этапы</option>
              {Object.entries(statusLabels).map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </Select>
          </label>
        }
        columns={[
          {
            key: "title",
            label: "Осмотр",
            render: (row) => <strong>{row.title}</strong>,
          },
          {
            key: "date",
            label: "Когда",
            render: (row) => displayTime(row.plannedAt),
          },
          {
            key: "unit",
            label: "Помещение",
            render: (row) =>
              overview.units.find((unit) => unit.id === row.unitId)?.number ??
              "—",
          },
          {
            key: "stage",
            label: "Этап",
            render: (row) => statusLabels[row.status],
          },
        ]}
      />
      {creating && writable && (
        <SidePanel
          title="Новый осмотр"
          busy={busy}
          onClose={() => setCreating(false)}
        >
          <Feedback error={error} />
          <HandoverPlanForm busy={busy} onSave={create} />
        </SidePanel>
      )}
      {selected && (
        <HandoverDetail
          key={session.user.id + ":" + selected}
          id={selected}
          canWrite={writable}
          onClose={() => setSelected("")}
          onChanged={page.reload}
        />
      )}
    </section>
  );
}
