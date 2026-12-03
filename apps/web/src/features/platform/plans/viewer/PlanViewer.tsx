import { useEffect, useMemo, useState } from "react";
import type {
  FloorPlan,
  Structure,
} from "../../../../../../../packages/contracts/src/operations-platform";
import { Button, IconButton, Select } from "../../../../ui";
import { SidePanel } from "../../../../ui/SidePanel";
import { ActionIcon } from "../../../business/ActionIcon";
import type { Ticket, Unit } from "../../../operations/shared";
import { isOpenTicket } from "../../../../../../../packages/contracts/src/domain";
import { downloadDxf } from "../dxf-download";
import { bounds, exportDxf, type View } from "../geometry";
import { PlanCanvas } from "../PlanCanvas";
import { copy } from "../../../../projectData";
import { formatArea } from "../../../../shared/format";
import { planContextLabel } from "./plan-label";
import type { PlanChoice } from "./plan-preview";
const noop = () => {};

function useImageHeight(source: string) {
  const [height, setHeight] = useState(700);
  useEffect(() => {
    if (!source) {
      setHeight(700);
      return;
    }
    let active = true;
    const image = new Image();
    image.onload = () => {
      if (active && image.naturalWidth)
        setHeight((1000 * image.naturalHeight) / image.naturalWidth);
    };
    image.src = source;
    return () => {
      active = false;
    };
  }, [source]);
  return height;
}

export function PlanViewer({
  plan,
  plans,
  structure,
  units,
  tickets,
  focusedUnitId,
  onSelectPlan,
  onClose,
  onEdit,
  onUnit,
}: {
  plan: FloorPlan;
  plans: PlanChoice[];
  structure: Structure;
  units: Unit[];
  tickets: Ticket[];
  focusedUnitId?: string;
  onSelectPlan: (id: string) => void;
  onClose: () => void;
  onEdit?: () => void;
  onUnit?: (id: string) => void;
}) {
  const imageHeight = useImageHeight(plan.image);
  const fit = useMemo(
    () => bounds(plan.geometry, plan.image, imageHeight),
    [plan.id, plan.version, plan.updatedAt, imageHeight],
  );
  const [view, setView] = useState<View>(fit);
  const [selected, select] = useState("");
  useEffect(() => {
    setView(fit);
    select(
      focusedUnitId
        ? (plan.geometry.find((shape) => shape.unitId === focusedUnitId)?.id ??
            (plan.markers.some((marker) => marker.unitId === focusedUnitId)
              ? `marker:${focusedUnitId}`
              : ""))
        : "",
    );
  }, [fit, focusedUnitId]);
  const propertyUnits = units.filter(
    (unit) =>
      unit.propertyId === plan.propertyId &&
      (!plan.floorId || unit.floorId === plan.floorId),
  );
  const unitLabels = new Map(
    propertyUnits.map((unit) => [unit.id, unit.number]),
  );
  const ticketUnits = new Set(
    tickets
      .filter((ticket) => isOpenTicket(ticket.status))
      .map((ticket) => ticket.unitId),
  );
  const shape = plan.geometry.find((item) => item.id === selected);
  const selectedUnitId =
    shape?.unitId ?? (selected.startsWith("marker:") ? selected.slice(7) : "");
  const selectedUnit = propertyUnits.find((unit) => unit.id === selectedUnitId);
  const activate = (id: string) => {
    const unitId = id.startsWith("marker:")
      ? id.slice(7)
      : plan.geometry.find(item => item.id === id)?.unitId;
    // Visible plan geometry is not itself a grant to open a room. Navigation
    // uses the same authorized unit set as the regular workspace cards.
    if (unitId && unitId !== focusedUnitId && propertyUnits.some(unit => unit.id === unitId)) onUnit?.(unitId);
  };
  const zoom = (factor: number) =>
    setView((current) => {
      const width = Math.max(0.1, Math.min(1e10, current.width * factor));
      const ratio = width / current.width;
      return {
        x: current.x + (current.width - width) / 2,
        y: current.y + (current.height - current.height * ratio) / 2,
        width,
        height: current.height * ratio,
      };
    });
  return (
    <SidePanel
      title={
        plan.kind === "floor"
          ? "План этажа"
          : plan.kind === "building"
            ? "План корпуса"
            : "Генплан"
      }
      onClose={onClose}
      footer={
        selectedUnit ? (
          <div className="plan-viewer__room" aria-live="polite">
            <div className="plan-viewer__room-heading">
              <strong>Помещение {selectedUnit.number}</strong>
              <div className="ui-actions">
                {onEdit && (
                  <IconButton label="Редактировать план" onClick={onEdit}>
                    <ActionIcon name="edit" />
                  </IconButton>
                )}
                <IconButton
                  label="Снять выбор помещения"
                  onClick={() => select("")}
                >
                  <ActionIcon name="close" />
                </IconButton>
              </div>
            </div>
            <div className="plan-viewer__room-meta">
              <span>{formatArea(selectedUnit.area, "ru")}</span>
              <span>
                {copy.ru.unitStatuses[
                  selectedUnit.status as keyof typeof copy.ru.unitStatuses
                ] ?? selectedUnit.status}
              </span>
              <span>Этаж {selectedUnit.floor}</span>
            </div>
            {selectedUnit.tenantName && (
              <small>{selectedUnit.tenantName}</small>
            )}
          </div>
        ) : onEdit ? (
          <Button onClick={onEdit}>
            <ActionIcon name="edit" />
            Редактировать план
          </Button>
        ) : undefined
      }
    >
      <div className="plan-viewer">
        {plans.length > 1 ? (
          <label>
            План
            <Select
              aria-label="План"
              value={plan.id}
              onChange={(event) => onSelectPlan(event.target.value)}
            >
              {plans.map((item) => (
                <option key={item.id} value={item.id}>
                  {planContextLabel(item, structure)}
                </option>
              ))}
            </Select>
          </label>
        ) : (
          <p className="plan-viewer__name">
            {planContextLabel(plan, structure)}
          </p>
        )}
        <div
          className="plan-viewer__toolbar"
          role="group"
          aria-label="Просмотр плана"
        >
          <IconButton label="Увеличить план" onClick={() => zoom(0.8)}>
            <ActionIcon name="zoomIn" />
          </IconButton>
          <IconButton label="Уменьшить план" onClick={() => zoom(1.25)}>
            <ActionIcon name="zoomOut" />
          </IconButton>
          <IconButton
            label="Показать план целиком"
            onClick={() => setView(fit)}
          >
            <ActionIcon name="fit" />
          </IconButton>
          <IconButton
            label="Скачать DXF"
            onClick={() =>
              void downloadDxf(
                `${plan.name.replace(/\.dxf$/i, "")}.dxf`,
                exportDxf(plan.geometry),
              )
            }
          >
            <ActionIcon name="download" />
          </IconButton>
        </div>
        <div className="plan-viewer__canvas">
          <PlanCanvas
            plan={plan}
            imageHeight={imageHeight}
            view={view}
            setView={setView}
            hidden={[]}
            selected={selected}
            select={select}
            onActivate={activate}
            tool="pan"
            points={[]}
            addPoint={noop}
            updateGeometry={noop}
            ticketUnits={ticketUnits}
            unitLabels={unitLabels}
            readOnly
            ariaLabel={`План ${plan.name}. Перемещение перетаскиванием, ${onUnit ? "открытие помещения кликом или клавишей Enter" : "выбор помещения кликом"}.`}
          />
        </div>
        {selected && !selectedUnit && (
          <div className="plan-viewer__selection">
            <span>
              {plan.isDefault
                ? "Контур здания"
                : shape?.label || shape?.layer || "Контур"}
            </span>
          </div>
        )}
      </div>
    </SidePanel>
  );
}
