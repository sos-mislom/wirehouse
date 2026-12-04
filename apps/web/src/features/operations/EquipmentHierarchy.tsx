import { DismissibleMessage } from "../../ui";
import { useId, useState } from "react";
import { apiRequest } from "../../api/client";
import {
  Button,
  Checkbox,
  IconButton,
  Input,
  Select,
  Textarea,
} from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import {
  ActionIcon,
  Feedback,
  Register,
  useResource,
} from "../business/shared";
import type {
  EquipmentHierarchy as Hierarchy,
  EngineeringSystem,
  EquipmentZone,
} from "../../../../../packages/contracts/src/equipment-hierarchy";
import type { Row, Unit } from "./shared";
import "./equipment-hierarchy.css";

export function EquipmentHierarchy({
  token,
  properties,
  units,
  equipment,
  propertyId,
  onPropertyChange,
  canWrite,
  onSaved,
  onEquipment,
}: {
  token: string;
  properties: { id: string; name: string }[];
  units: Unit[];
  equipment: Row[];
  propertyId: string;
  onPropertyChange: (id: string) => void;
  canWrite: boolean;
  onSaved: () => Promise<unknown>;
  onEquipment: (id: string) => void;
}) {
  const property = propertyId || properties[0]?.id || "";
  const resource = useResource<Hierarchy>(
    token,
    `/api/equipment-hierarchy?propertyId=${encodeURIComponent(property)}`,
    { zones: [], systems: [], buildings: [] },
  );
  const [zonesOpen, setZonesOpen] = useState(false),
    [draft, setDraft] = useState<Record<string, any> | null>(null),
    [initial, setInitial] = useState("");
  const formId = useId();
  const open = (
    kind: "systems" | "zones",
    record?: EngineeringSystem | EquipmentZone,
  ) => {
    const value = {
      kind,
      propertyId: property,
      name: "",
      description: "",
      active: true,
      unitId: "",
      zoneId: "",
      buildingId: "",
      ...record,
    };
    setInitial(JSON.stringify(value));
    setDraft(value);
    resource.setError("");
  };
  const field = (key: string, value: unknown) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  const location = (row: EngineeringSystem) =>
    row.unitId
      ? `Помещение ${units.find((u) => u.id === row.unitId)?.number ?? "—"}`
      : `Зона · ${resource.data.zones.find((z) => z.id === row.zoneId)?.name ?? "—"}`;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const { id, kind, createdAt, createdBy, ...body } = draft;
    if (kind === "zones") {
      delete body.unitId;
      delete body.zoneId;
    } else delete body.buildingId;
    const success = await resource.run(async () => {
      await apiRequest(
        `/api/equipment-hierarchy/${kind}${id ? `/${id}` : ""}`,
        {
          token,
          method: "POST",
          body: {
            ...body,
            unitId: body.unitId || null,
            zoneId: body.zoneId || null,
            ...(kind === "zones"
              ? {
                  unitId: undefined,
                  zoneId: undefined,
                  buildingId: body.buildingId || null,
                }
              : {}),
          },
        },
      );
      await onSaved();
    });
    if (success) setDraft(null);
  };
  return (
    <section className="equipment-hierarchy">
      <div className="workspace-toolbar-row">
        <Select
          aria-label="Объект систем"
          value={property}
          onChange={(e) => onPropertyChange(e.target.value)}
        >
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <IconButton label="Зоны объекта" onClick={() => setZonesOpen(true)}>
          <ActionIcon name="list" />
        </IconButton>
        {canWrite && (
          <IconButton
            label="Добавить систему"
            variant="primary"
            disabled={!property}
            onClick={() => open("systems")}
          >
            <ActionIcon name="plus" />
          </IconButton>
        )}
      </div>
      <Feedback
        error={resource.error}
        loading={resource.loading}
      />
      <Register
        title="Инженерные системы"
        rows={resource.data.systems}
        searchText={(s) => `${s.name} ${location(s)}`}
        onSelect={(s) => open("systems", s)}
        columns={[
          {
            key: "name",
            label: "Система",
            render: (s) => <strong>{s.name}</strong>,
          },
          { key: "location", label: "Место установки", render: location },
          {
            key: "count",
            label: "Оборудование",
            render: (s) => equipment.filter((e) => e.systemId === s.id).length,
          },
          {
            key: "active",
            label: "Состояние",
            render: (s) => (s.active ? "Действует" : "Отключена"),
          },
        ]}
        empty="Добавьте систему и укажите помещение или общую зону."
      />
      {zonesOpen && (
        <SidePanel title="Зоны объекта" onClose={() => setZonesOpen(false)}>
          <Register
            title="Зоны"
            rows={resource.data.zones}
            searchText={(z) => z.name}
            onSelect={(z) => open("zones", z)}
            action={
              canWrite ? (
                <IconButton
                  label="Добавить зону"
                  variant="primary"
                  onClick={() => open("zones")}
                >
                  <ActionIcon name="plus" />
                </IconButton>
              ) : undefined
            }
            columns={[
              {
                key: "name",
                label: "Зона",
                render: (z) => <strong>{z.name}</strong>,
              },
              {
                key: "building",
                label: "Строение",
                render: (z) =>
                  resource.data.buildings.find((b) => b.id === z.buildingId)
                    ?.name ?? "Весь объект",
              },
              {
                key: "status",
                label: "Состояние",
                render: (z) => (z.active ? "Действует" : "Отключена"),
              },
            ]}
          />
        </SidePanel>
      )}
      {draft && (
        <SidePanel
          title={
            draft.id
              ? draft.name
              : draft.kind === "zones"
                ? "Новая зона"
                : "Новая система"
          }
          onClose={() => setDraft(null)}
          busy={resource.busy}
          dirty={JSON.stringify(draft) !== initial}
          footer={
            canWrite ? (
              <Button
                type="submit"
                form={formId}
                variant="primary"
                busy={resource.busy}
              >
                Сохранить
              </Button>
            ) : undefined
          }
        >
          {resource.error && (
            <DismissibleMessage message={resource.error} className="notice notice--error" role="alert" />
          )}
          <form id={formId} className="form-grid" onSubmit={save}>
            <label className="form-wide">
              Название
              <Input
                required
                disabled={!canWrite || resource.busy}
                value={draft.name}
                onChange={(e) => field("name", e.target.value)}
              />
            </label>
            {draft.kind === "zones" ? (
              <label>
                Строение
                <Select
                  aria-label="Строение"
                  disabled={!canWrite || resource.busy}
                  value={draft.buildingId ?? ""}
                  onChange={(e) => field("buildingId", e.target.value)}
                >
                  <option value="">Весь объект</option>
                  {resource.data.buildings.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </label>
            ) : (
              <label className="form-wide">
                Место установки
                <Select
                  aria-label="Место установки"
                  required
                  disabled={!canWrite || resource.busy}
                  value={
                    draft.unitId
                      ? `unit:${draft.unitId}`
                      : draft.zoneId
                        ? `zone:${draft.zoneId}`
                        : ""
                  }
                  onChange={(e) => {
                    const [kind, id] = e.target.value.split(":");
                    setDraft((d) =>
                      d
                        ? {
                            ...d,
                            unitId: kind === "unit" ? id : "",
                            zoneId: kind === "zone" ? id : "",
                          }
                        : d,
                    );
                  }}
                >
                  <option value="">Выберите помещение или зону</option>
                  <optgroup label="Помещения">
                    {units
                      .filter((u) => u.propertyId === property)
                      .map((u) => (
                        <option key={u.id} value={`unit:${u.id}`}>
                          {u.number}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="Зоны">
                    {resource.data.zones
                      .filter((z) => z.active || z.id === draft.zoneId)
                      .map((z) => (
                        <option key={z.id} value={`zone:${z.id}`}>
                          {z.name}
                        </option>
                      ))}
                  </optgroup>
                </Select>
              </label>
            )}
            <label className="form-wide">
              Описание
              <Textarea
                disabled={!canWrite || resource.busy}
                rows={3}
                value={draft.description ?? ""}
                onChange={(e) => field("description", e.target.value)}
              />
            </label>
            <Checkbox
              disabled={!canWrite || resource.busy}
              checked={draft.active}
              onChange={(e) => field("active", e.target.checked)}
            >
              Действует
            </Checkbox>
          </form>
          {draft.kind === "systems" && draft.id && (
            <section className="equipment-hierarchy__members">
              <h3>Оборудование системы</h3>
              {equipment
                .filter((e) => e.systemId === draft.id)
                .map((e) => (
                  <Button
                    key={e.id}
                    variant="text"
                    disabled={resource.busy || JSON.stringify(draft)!==initial}
                    title={JSON.stringify(draft)!==initial?'Сначала сохраните изменения':undefined}
                    onClick={() => {
                      setDraft(null);
                      onEquipment(e.id);
                    }}
                  >
                    {e.name}
                  </Button>
                ))}
              {!equipment.some((e) => e.systemId === draft.id) && (
                <p className="field-hint">
                  Оборудование ещё не добавлено. Выберите эту систему в карточке
                  оборудования.
                </p>
              )}
            </section>
          )}
        </SidePanel>
      )}
    </section>
  );
}
