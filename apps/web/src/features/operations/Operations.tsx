import { DismissibleMessage } from "../../ui";
import { useEffect, useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { ActionIcon, Register } from "../business/shared";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { SidePanel } from "../../ui/SidePanel";
import "./workspace.css";
import { useSurfaceView } from "./useSurfaceView";
import { AccessWorkspace } from "../business/AccessWorkspace";
import { ReadingsWorkspace } from "../business/ReadingsWorkspace";
import { MaintenanceProgress } from "../business/MaintenanceProgress";
import { MaintenanceImport } from "../platform/MaintenanceImport";
import { MaintenanceSchedule } from "./MaintenanceSchedule";
import { Button, IconButton, Select } from "../../ui";
import { OperationCard } from "./OperationCard";
import { OperationEditor } from "./OperationEditor";
import {
  Props,
  tabs,
  tabPermission,
  roleNames,
  statusNames,
  resourceNames,
} from "./shared";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useOperationsModel } from "./useOperationsModel";
import { Catalog } from "../platform/Catalog";
import { Estimates } from "../platform/Estimates";
import { AuditLog } from "../platform/AuditLog";
import {EquipmentHierarchy} from './EquipmentHierarchy';
import { canAccessStaffTab } from "../../shared/manager-screen-access";
import {
  isOperationsTab,
  operationsRouteError,
  supportsOperationsRecord,
} from "../../shared/operations-route";
export function Operations(props: Props) {
  const { readingNotification } = useWorkspace();
  const model = useOperationsModel(props);
  const [localSelectedRow, setLocalSelectedRow] = useState("");
  const routeError = props.route ? operationsRouteError(props.route) : "";
  const useRecordRoute =
    props.route && supportsOperationsRecord(props.route.tab);
  const selectedRow = useRecordRoute ? props.route!.recordId : localSelectedRow;
  const setSelectedRow = (recordId: string) => {
    if (useRecordRoute && props.onRouteChange)
      props.onRouteChange((current) => ({ ...current, recordId }));
    else setLocalSelectedRow(recordId);
  };
  const [meterView, setMeterView] = useState("meters");
  const [equipmentView,setEquipmentView]=useState('registry');
  useEffect(()=>{if(model.tab==='equipment'&&selectedRow)setEquipmentView('registry');},[model.tab,selectedRow]);
  useEffect(() => {
    if (readingNotification) setMeterView("readings");
  }, [readingNotification?.requestId]);
  const [planView, setPlanView] = useSurfaceView(
    `wirehouse.view.operations-plan:${props.user.id}`,
    "schedule",
    ["schedule", "progress", "import"] as const,
  );
  const {
    initialTab,
    user,
    tab,
    setTab,
    setDraft,
    setError,
    setQuery,
    setProperty,
    error,
    notice,
    query,
    property,
    overview,
    rows,
    onCreateUser,
    create,
    draft,
    save,
    data,
    busy,
    readingMeter,
    setReadingMeter,
    unitName,
    token,
  } = model;
  const group = ["plans", "templates"].includes(tab)
    ? "plans"
    : ["services", "materials", "contractors"].includes(tab)
      ? "services"
      : tab;
  const switchTab = (key: string) => {
    model.setNotice("");
    setTab(key);
    setDraft(null);
    setError("");
    setQuery("");
    if (!props.route) setProperty("");
  };
  useEffect(() => {
    setLocalSelectedRow("");
    setDraft(null);
    setReadingMeter("");
    setMeterView("meters");
  }, [tab, setDraft, setReadingMeter]);
  const selectedRecord = (data[tab as keyof typeof data] ?? []).find(
    (r) => r.id === selectedRow && (!property || r.propertyId === property),
  );
  useEffect(() => {
    if (readingMeter) setSelectedRow("");
  }, [readingMeter]);
  const mainTabs = Object.entries(tabs)
    .filter(
      ([key]) =>
        (initialTab === "users"
          ? ["users", "access", "audit"].includes(key)
          : ![
              "users",
              "access",
              "audit",
              "templates",
              "materials",
              "contractors",
            ].includes(key)) &&
        (!["users", "access", "audit"].includes(key) || canAccessStaffTab(user, key)),
    )
    .map(([id, label]) => ({ id, label, disabled: busy }));
  const allowedStaffTab = initialTab === "users" ? mainTabs[0]?.id : undefined;
  useEffect(() => {
    if (allowedStaffTab && !canAccessStaffTab(user, tab)) setTab(allowedStaffTab);
  }, [allowedStaffTab, user, tab]);
  const activePlanView = selectedRow && tab === "plans" ? "schedule" : planView;
  const showRegister =
    ![
      "access",
      "audit",
      "estimates",
      "templates",
      "materials",
      "contractors",
    ].includes(tab) &&
    !(
      tab === "meters" &&
      (meterView === "readings" || Boolean(readingMeter))
    ) &&
    !(tab === "plans" && activePlanView !== "schedule");
  if (routeError)
    return (
      <section className="mvp-page operations-page">
        <div className="mvp-page-header">
          <h2>Эксплуатация</h2>
        </div>
        <DismissibleMessage message={routeError} className="notice notice--error" role="alert" />
        <Button
          onClick={() =>
            props.onRouteChange?.((current) => ({
              tab: isOperationsTab(current.tab) ? current.tab : "equipment",
              recordId: "",
              propertyId: "",
            }))
          }
        >
          Открыть список раздела
        </Button>
      </section>
    );
  return (
    <section className="mvp-page operations-page">
      <div className="mvp-page-header">
        <div>
          <h2>
            {initialTab === "users" ? "Пользователи и доступ" : "Эксплуатация"}
          </h2>
        </div>
      </div>
      <WorkspaceTabs
        idPrefix="operations-main"
        label={
          initialTab === "users"
            ? "Пользователи и доступ"
            : "Разделы эксплуатации"
        }
        items={mainTabs}
        value={group}
        onChange={(id) => {
          setPlanView("schedule");
          switchTab(id);
        }}
      />
      <div
        className="workspace-pane"
        role="tabpanel"
        id={`operations-main-panel-${group}`}
        aria-labelledby={`operations-main-tab-${group}`}
      >
        {group === "plans" && (
          <WorkspaceTabs
            label="ППР: представление"
            items={[
              { id: "schedule", label: "Графики" },
              { id: "progress", label: "План и факт" },
              { id: "templates", label: "Регламенты" },
              ...(hasPermission(user, "maintenance.write") &&
              hasPermission(user, "imports.write")
                ? [{ id: "import", label: "Импорт" }]
                : []),
            ]}
            value={tab === "templates" ? "templates" : activePlanView}
            onChange={(id) => {
              if (id === "templates") switchTab("templates");
              else {
                setSelectedRow("");
                setPlanView(id as "schedule" | "progress" | "import");
                if (tab !== "plans") switchTab("plans");
              }
            }}
          />
        )}
        {group === "services" && (
          <WorkspaceTabs
            label="Услуги: представление"
            items={[
              { id: "services", label: "Каталог" },
              { id: "materials", label: "Материалы" },
              { id: "contractors", label: "Подрядчики" },
            ]}
            value={tab}
            onChange={switchTab}
          />
        )}
        {tab==='equipment'&&<WorkspaceTabs label='Оборудование: представление' value={equipmentView} onChange={(id)=>{setEquipmentView(id);setSelectedRow('');}} items={[{id:'registry',label:'Реестр'},{id:'hierarchy',label:'Системы и зоны'}]}/>}
        {error && (
          <DismissibleMessage message={error} className="notice notice--error" role="alert" />
        )}
        {notice && (
          <DismissibleMessage message={notice} className="notice" role="status" />
        )}
        {tab === "meters" && (
          <WorkspaceTabs
            label="Учёт приборов"
            items={[
              { id: "meters", label: "Приборы" },
              { id: "readings", label: "Показания" },
            ]}
            value={readingMeter ? "readings" : meterView}
            onChange={(id) => {
              if (id === "meters") {
                setMeterView("meters");
                setReadingMeter("");
              } else setMeterView("readings");
            }}
          />
        )}
        {tab === "plans" && activePlanView === "progress" && (
          <MaintenanceProgress />
        )}
        {tab === "plans" &&
          activePlanView === "import" &&
          hasPermission(user, "maintenance.write") &&
          hasPermission(user, "imports.write") && (
            <MaintenanceImport
              token={token}
              onImported={async () => {
                await model.load();
                await model.onRefresh();
              }}
            />
          )}
        {tab==='equipment'&&equipmentView==='hierarchy'?<EquipmentHierarchy token={token} properties={overview.properties} units={overview.units} equipment={data.equipment} propertyId={property} onPropertyChange={setProperty} canWrite={hasPermission(user,'equipment.write')} onSaved={async()=>{await model.load();await model.onRefresh();}} onEquipment={(id)=>{setEquipmentView('registry');setSelectedRow(id);}}/>:tab === "access" ? (
          <AccessWorkspace />
        ) : tab === "meters" &&
          (meterView === "readings" || Boolean(readingMeter)) ? (
          <ReadingsWorkspace
            initialMeterId={readingMeter}
            onCreateMeter={() => {
              setReadingMeter("");
              setMeterView("meters");
              create();
            }}
          />
        ) : tab === "audit" ? (
          <AuditLog token={token} />
        ) : tab === "estimates" ? (
          <Estimates {...props} services={data.services} />
        ) : ["templates", "materials", "contractors"].includes(tab) ? (
          <Catalog
            key={tab}
            kind={tab as "templates" | "materials" | "contractors"}
            {...props}
          />
        ) : showRegister ? (
          <>
            {tab === "plans" ? (
              <MaintenanceSchedule model={model} selectedId={selectedRow} onSelect={setSelectedRow} />
            ) : <>
            {tab !== "users" && (
              <div className="workspace-toolbar-row">
                <Select
                  aria-label="Объект"
                  value={property}
                  onChange={(e) => setProperty(e.target.value)}
                >
                  <option value="">Все объекты</option>
                  {overview.properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <Register
              title={tabs[tab] ?? "Записи"}
              empty={operationEmptyText(
                tab,
                Boolean(tabPermission[tab] && hasPermission(user, tabPermission[tab])),
              )}
              rows={rows}
              selectedId={selectedRow}
              toolbarAction={tabPermission[tab] &&
                hasPermission(user, tabPermission[tab]) && (
                  <IconButton
                    label={`Добавить: ${tabs[tab] ?? "запись"}`}
                    variant="primary"
                    type="button"
                    onClick={tab === "users" ? onCreateUser : create}
                    disabled={busy || (tab === "users" && !onCreateUser)}
                  >
                    <ActionIcon name="plus" />
                  </IconButton>
                )}
              onSelect={(r) => {
                if (tab === "users" && hasPermission(user, "users.manage") && (r.canEdit ?? user.role === "admin")) {
                  setError("");
                  model.setNotice("");
                  setDraft({ ...r, password: "" });
                } else setSelectedRow(r.id);
              }}
              searchText={(r) =>
                `${r.name ?? r.fullName} ${r.serialNumber ?? ""}`
              }
              columns={[
                {
                  key: "name",
                  label: tab === "users" ? "Имя" : "Название",
                  render: (r) => <strong>{r.name ?? r.fullName}</strong>,
                },
                {
                  key: "property",
                  label: "Объект",
                  render: (r) =>
                    overview.properties.find((p) => p.id === r.propertyId)
                      ?.name ?? "—",
                  optional: true,
                },
                {
                  key: "context",
                  label: tab === "users" ? "Роль" : "Контекст",
                  render: (r) =>
                    r.unitId
                      ? `Помещение ${unitName(r.unitId)}`
                      : r.role
                        ? roleNames[String(r.role)]
                        : r.zoneId ? `Зона ${data.zones.find((z)=>z.id===r.zoneId)?.name??'—'}` : (r.category ??
                          (r.resource
                            ? resourceNames[String(r.resource)]
                            : "—")),
                  optional: true,
                },
                {
                  key: "status",
                  label: tab === "users" ? "Статус" : "Состояние",
                  render: (r) =>
                    tab === "users"
                        ? r.isActive
                          ? "Активен"
                          : "Заблокирован"
                        : r.status
                          ? (statusNames[String(r.status)] ?? "Другой статус")
                          : r.active === false
                            ? "Отключено"
                            : "Действует",
                },
              ]}
            />
            </>}
            {selectedRecord && !draft && (
              <SidePanel
                title={
                  selectedRecord.name ||
                  selectedRecord.fullName ||
                  "Детали записи"
                }
                onClose={() => {
                  if (tab === "plans") setPlanView("schedule");
                  setSelectedRow("");
                }}
              >
                <OperationCard row={selectedRecord} model={model} />
              </SidePanel>
            )}
            {selectedRow && model.loaded && !error && !selectedRecord && (
              <p className="notice" role="status">
                Запись не найдена или недоступна в выбранном контексте.
              </p>
            )}
          </>
        ) : null}
        {draft && <OperationEditor model={model} />}
      </div>
    </section>
  );
}

// One empty state per list: say what belongs here and how it gets filled.
function operationEmptyText(tab: string, canAdd: boolean) {
  const what: Record<string, string> = {
    estimates: "Смет и актов пока нет.",
    templates: "Регламентов пока нет.",
    materials: "Материалов пока нет.",
    contractors: "Подрядчиков пока нет.",
    equipment: "Оборудования пока нет.",
    plans: "Графиков ППР пока нет.",
    services: "Услуг пока нет.",
    meters: "Счётчиков пока нет.",
    news: "Объявлений пока нет.",
    expenses: "Расходов пока нет.",
    users: "Пользователей пока нет.",
    access: "Выданных доступов пока нет.",
    audit: "Изменений пока нет.",
  };
  const head = what[tab] ?? "Записей пока нет.";
  if (tab === "audit") return head;
  return canAdd ? `${head} Добавьте первую запись кнопкой «+».` : head;
}
