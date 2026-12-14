import { lazy, Suspense, useEffect, useState } from "react";
import type {
  FloorPlan,
  Structure,
} from "../../../../../../../packages/contracts/src/operations-platform";
import { useLiveQuery } from "../../../../realtime/RealtimeContext";
import { Button, IconButton } from "../../../../ui";
import { SidePanel } from "../../../../ui/SidePanel";
import { ActionIcon } from "../../../business/ActionIcon";
import type { Ticket, Unit } from "../../../operations/shared";
import type { PlanPreview } from "./plan-preview";
import { usePlanThumbnail } from "./usePlanThumbnail";
import "./plan-viewer.css";

const PlanViewer = lazy(() =>
  import("./PlanViewer").then((module) => ({ default: module.PlanViewer })),
);
type Props = {
  token: string;
  propertyId: string;
  buildingId?: string | null;
  unitId?: string;
  units: Unit[];
  tickets: Ticket[];
  onEdit?: (plan: FloorPlan) => void;
  onUnit?: (id: string) => void;
  compact?: boolean;
  title?: string;
};

export function BuildingPlanCard(props: Props) {
  const path = `/api/floorplans?propertyId=${encodeURIComponent(props.propertyId)}${props.buildingId ? `&buildingId=${encodeURIComponent(props.buildingId)}` : ""}${props.unitId ? `&unitId=${encodeURIComponent(props.unitId)}` : ""}`;
  const resource = useLiveQuery<{ items: PlanPreview[] }>(props.token, path, {
    items: [],
  });
  const propertyPlans = resource.data.items.filter(
    (plan) => plan.propertyId === props.propertyId,
  );
  const viewerPlans = props.unitId
    ? propertyPlans
    : [...propertyPlans].sort((a, b) => {
        const rank = { site: 0, building: 1, floor: 2 };
        return (
          rank[a.kind] - rank[b.kind] ||
          a.name.localeCompare(b.name, "ru", { numeric: true }) ||
          a.id.localeCompare(b.id)
        );
      });
  const plan = props.unitId
    ? propertyPlans[0]
    : propertyPlans
        .filter((plan) =>
          props.buildingId
            ? plan.kind === "building" && plan.buildingId === props.buildingId
            : plan.kind === "site" && !plan.floorId && !plan.buildingId,
        )
        .sort(
          (a, b) =>
            Number(b.thumbnailAvailable || b.hasImage) -
              Number(a.thumbnailAvailable || a.hasImage) ||
            Number(Boolean(a.isDefault)) - Number(Boolean(b.isDefault)) ||
            (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
            a.id.localeCompare(b.id),
        )[0];
  const [open, setOpen] = useState(false),
    [selectedId, setSelectedId] = useState("");
  const label =
    props.title ??
    (props.unitId
      ? "План помещения"
      : props.buildingId
        ? "План корпуса"
        : "План здания");
  const thumbnail = usePlanThumbnail(props.token, plan);
  const full = useLiveQuery<{ item: FloorPlan | null }>(
    props.token,
    `/api/floorplans/${selectedId}/full`,
    { item: null },
    { enabled: open && Boolean(selectedId) },
  );
  const structure = useLiveQuery<Structure>(
    props.token,
    "/api/structure",
    { buildings: [], entrances: [], floors: [] },
    { enabled: open },
  );
  const viewedPlan = full.data.item?.id === selectedId ? full.data.item : null;
  const selectedMetadata = viewerPlans.find((item) => item.id === selectedId);
  const sameContext =
    viewedPlan?.propertyId === props.propertyId &&
    (!props.buildingId || viewedPlan?.buildingId === props.buildingId);
  useEffect(() => {
    setOpen(false);
    setSelectedId("");
  }, [props.propertyId, props.buildingId, props.unitId, props.token]);
  const openPlan = () => {
    if (plan) {
      setSelectedId(plan.id);
      setOpen(true);
    }
  };
  const loadingPanel = (
    <SidePanel title="План" onClose={() => setOpen(false)}>
      <div
        className="plan-viewer-loading"
        role="status"
        aria-label="Загрузка плана"
      >
        <span className="plan-viewer-loading__surface" />
      </div>
    </SidePanel>
  );
  return (
    <section
      className={`building-plan-card ${props.compact ? "building-plan-card--compact" : "mvp-card"}`}
      aria-label={label}
    >
      <div className="building-plan-card__heading">
        {props.compact ? <h5>{label}</h5> : <h3>{label}</h3>}
        {plan && (
          <IconButton
            label={`Открыть: ${label.toLocaleLowerCase("ru")}`}
            onClick={openPlan}
          >
            <ActionIcon name="fit" />
          </IconButton>
        )}
      </div>
      {plan && plan.isDefault && !plan.hasImage && (plan.geometryCounts?.shapes ?? 0) <= 1 ? (
        // A generated base scheme without a drawing used to fill the card with
        // an empty frame; say so briefly and leave the space to the figures.
        <div className="building-plan-card__empty building-plan-card__empty--base">
          <p>План ещё не загружен. Пока доступна базовая схема.</p>
          <div className="mvp-actions">
            {props.onEdit && (
              <Button variant="primary" onClick={() => props.onEdit?.(plan as unknown as FloorPlan)}>
                Загрузить план
              </Button>
            )}
            <Button onClick={openPlan}>Открыть схему</Button>
          </div>
        </div>
      ) : plan ? (
        <>
          <button
            type="button"
            className="building-plan-preview"
            onClick={openPlan}
            aria-label={`Открыть ${label.toLocaleLowerCase("ru")}: ${plan.name}`}
          >
            {thumbnail.url ? (
              <img src={thumbnail.url} alt="" width={320} height={240} />
            ) : plan.thumbnailAvailable && !thumbnail.failed ? (
              <span
                className="building-plan-preview__skeleton"
                aria-hidden="true"
              />
            ) : (
              <span className="building-plan-preview__fallback">
                <ActionIcon name="fit" />
                <span>Открыть план</span>
              </span>
            )}
          </button>
          <div className="building-plan-card__caption">
            <span>{plan.name}</span>
            {plan.isDefault && <small>Базовая схема</small>}
          </div>
        </>
      ) : resource.error ? (
        <div className="building-plan-card__empty" role="alert">
          <p>{resource.error}</p>
          <Button onClick={() => void resource.load()}>Повторить</Button>
        </div>
      ) : (
        <p
          className="building-plan-card__empty"
          role={resource.loading ? "status" : undefined}
        >
          {resource.loading || !resource.hasData
            ? "Загрузка плана…"
            : "План не добавлен"}
        </p>
      )}
      {open && full.error ? (
        <SidePanel title="План недоступен" onClose={() => setOpen(false)}>
          <p role="alert">{full.error}</p>
          {![401, 403, 404].includes(full.errorStatus ?? 0) && (
            <Button onClick={() => void full.load()}>Повторить</Button>
          )}
        </SidePanel>
      ) : open && viewedPlan && sameContext && selectedMetadata ? (
        <Suspense fallback={loadingPanel}>
          <PlanViewer
            plan={viewedPlan}
            plans={viewerPlans}
            focusedUnitId={props.unitId}
            structure={structure.data}
            units={props.units}
            tickets={props.tickets}
            onSelectPlan={setSelectedId}
            onClose={() => setOpen(false)}
            onUnit={props.onUnit ? id => {
              if (id === props.unitId || !props.units.some(unit => unit.id === id && unit.propertyId === props.propertyId)) return;
              setOpen(false);
              props.onUnit?.(id);
            } : undefined}
            onEdit={
              props.onEdit
                ? () => {
                    setOpen(false);
                    props.onEdit?.(viewedPlan);
                  }
                : undefined
            }
          />
        </Suspense>
      ) : open && !resource.loading && resource.hasData && !selectedMetadata ? (
        <SidePanel title="План недоступен" onClose={() => setOpen(false)}>
          <p>Выбранный план больше недоступен.</p>
        </SidePanel>
      ) : open ? (
        loadingPanel
      ) : null}
    </section>
  );
}
