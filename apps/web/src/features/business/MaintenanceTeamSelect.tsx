import { Select } from "../../ui";
import { useResource } from "./shared";
import type { MaintenanceReportOptions } from "../../../../../packages/contracts/src/maintenance-progress";

export function MaintenanceTeamSelect({
  token,
  propertyId,
  value,
  onChange,
}: {
  token: string;
  propertyId: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const resource = useResource<MaintenanceReportOptions>(
    token,
    "/api/maintenance/options",
    { properties: [], teams: [] },
  );
  return (
    <label>
      Ответственная служба
      <Select
        aria-label="Ответственная служба"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={resource.loading}
      >
        <option value="">Не назначена</option>
        {resource.data.teams
          .filter(
            (t) => t.propertyId === propertyId && (t.active || t.id === value),
          )
          .map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.active ? "" : " · отключена"}
            </option>
          ))}
      </Select>
      {resource.error && (
        <small role="alert">
          Не удалось загрузить службы. Закройте и откройте форму повторно.
        </small>
      )}
    </label>
  );
}

export function MaintenanceTeamName({
  token,
  value,
}: {
  token: string;
  value?: string | null;
}) {
  const resource = useResource<MaintenanceReportOptions>(
    token,
    "/api/maintenance/options",
    { properties: [], teams: [] },
  );
  if (!value) return <>Не назначена</>;
  if (resource.loading) return <>Загрузка…</>;
  return (
    <>
      {resource.data.teams.find((team) => team.id === value)?.name ||
        "Служба недоступна"}
    </>
  );
}
