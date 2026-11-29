import { Select } from "../../ui";
import type { OperationsModel } from "./useOperationsModel";

export function EquipmentLocationFields({ model }: { model: OperationsModel }) {
  const { draft, setDraft, overview, data } = model;
  if (!draft) return null;
  const zones = data.zones ?? [],
    systems = data.systems ?? [];
  const unitId = draft.unitId || null,
    zoneId = draft.zoneId || null;
  const matching = systems.filter(
    (s) =>
      s.propertyId === draft.propertyId &&
      (s.active || s.id === draft.systemId) &&
      (s.unitId ?? null) === unitId &&
      (s.zoneId ?? null) === zoneId,
  );
  return (
    <>
      <label>
        Место установки
        <Select
          aria-label="Место установки"
          required
          value={unitId ? `unit:${unitId}` : zoneId ? `zone:${zoneId}` : ""}
          onChange={(e) => {
            const [kind, id] = e.target.value.split(":");
            setDraft((d) =>
              d
                ? {
                    ...d,
                    unitId: kind === "unit" ? id : null,
                    zoneId: kind === "zone" ? id : null,
                    systemId: null,
                  }
                : d,
            );
          }}
        >
          <option value="">Выберите помещение или зону</option>
          <optgroup label="Помещения">
            {overview.units
              .filter((u) => u.propertyId === draft.propertyId)
              .map((u) => (
                <option key={u.id} value={`unit:${u.id}`}>
                  {u.number}
                </option>
              ))}
          </optgroup>
          <optgroup label="Общие зоны">
            {zones
              .filter(
                (z) =>
                  z.propertyId === draft.propertyId &&
                  (z.active || z.id === zoneId),
              )
              .map((z) => (
                <option key={z.id} value={`zone:${z.id}`}>
                  {z.name}
                </option>
              ))}
          </optgroup>
        </Select>
      </label>
      <label>
        Инженерная система
        <Select
          aria-label="Инженерная система"
          value={draft.systemId ?? ""}
          onChange={(e) =>
            setDraft((d) =>
              d ? { ...d, systemId: e.target.value || null } : d,
            )
          }
        >
          <option value="">Без системы</option>
          {matching.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.active ? "" : " · отключена"}
            </option>
          ))}
        </Select>
      </label>
    </>
  );
}
