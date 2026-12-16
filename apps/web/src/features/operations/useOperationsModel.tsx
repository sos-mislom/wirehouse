import { localDay } from "../../shared/calendar";
import { useLiveQuery } from "../../realtime/RealtimeContext";
import { useEffect,useRef,useState, type FormEvent } from "react";
import {onCommandDelivered,tokenOwner} from '../../platform/outbox';
import { operationFormDto } from "../../api/operation-form";
import {
  hasPermission,
  rolePermissions,
} from "../../../../../packages/contracts/src/permissions";
import { Checkbox, Input, Select, Textarea } from "../../ui";
import {
  isOperationsTab,
  supportsOperationsProperty,
} from "../../shared/operations-route";
import {
  OperationsData,
  Props,
  emptyData,
  request,
  roleNames,
  specialtyNames,
} from "./shared";
export const deliveredDraftChanged = 'Предыдущий вариант сохранён. Новые изменения ещё не отправлены.';
export function useOperationsModel({
  token,
  user,
  overview,
  tickets,
  onRefresh,
  onUnit,
  onTicket,
  initialTab = "equipment",
  route,
  onRouteChange,
  onCreateUser,
}: Props) {
  const [localTab, setLocalTab] = useState(initialTab);
  const tab = route?.tab ?? localTab;
  const setTab = (value: string) => {
    if (route && onRouteChange && isOperationsTab(value))
      onRouteChange((current) => ({
        ...current,
        tab: value,
        recordId: "",
        propertyId: supportsOperationsProperty(value) ? current.propertyId : "",
      }));
    else setLocalTab(value);
  };
  const resource = useLiveQuery<OperationsData>(
    token,
    "/api/operations?floorplans=omit&audit=omit",
    emptyData,
  );
  const data = resource.data;
  const [draft, setDraft] = useState<Record<string, any> | null>(null);
  const [failure, setError] = useState("");
  const error = failure || resource.error;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [localProperty, setLocalProperty] = useState("");
  const property = route?.propertyId ?? localProperty;
  const setProperty = (value: string) => {
    if (route && onRouteChange)
      onRouteChange((current) => ({
        ...current,
        propertyId: value,
        recordId: "",
      }));
    else setLocalProperty(value);
  };
  const [query, setQuery] = useState("");
  const [readingMeter, setReadingMeter] = useState("");
  const load = resource.load;
  const queuedDraft=useRef<{owner:string;path:string;method:string;body:string}|null>(null);
  const latest=useRef({draft,tab,token,load,onRefresh});
  latest.current={draft,tab,token,load,onRefresh};
  const comparable=(body:Record<string,unknown>)=>{const{updatedAt,...fields}=body;return JSON.stringify(fields);};
  useEffect(()=>onCommandDelivered(({entry,result})=>{
    const queued=queuedDraft.current,current=latest.current;
    if(!queued||!current.draft||entry.owner!==queued.owner||entry.owner!==tokenOwner(current.token)||entry.path!==queued.path||entry.method!==queued.method||comparable(entry.body as Record<string,unknown>)!==queued.body)return;
    const path=`/api/operations/${current.tab}${current.draft.id?`/${current.draft.id}`:''}`;
    if(path!==queued.path||!result?.item?.id||!result.item.updatedAt||(current.draft.id&&current.draft.id!==result.item.id))return;
    queuedDraft.current=null;
    void current.load().catch(()=>{});void current.onRefresh().catch(()=>{});
    if(comparable(operationFormDto(current.tab,current.draft))!==queued.body){
      setDraft({...current.draft,id:result.item.id,updatedAt:result.item.updatedAt,takeReadingAfterSave:current.tab==='meters'&&current.draft.takeReading});
      setNotice(deliveredDraftChanged);return;
    }
    setDraft(null);setNotice('Изменения сохранены');
    if(current.tab==='meters'&&!current.draft.id&&current.draft.takeReading&&result?.item?.id)setReadingMeter(result.item.id);
  }),[]);
  const change = (key: string, value: unknown) =>
    setDraft((current) => ({
      ...current,
      [key]: value,
      ...(tab === "plans" && key === "unitId" ? { equipmentId: "" } : {}),
      ...(tab === "plans" && key === "nextDate" && typeof value === "string" && value
        ? { planYear: Number(value.slice(0, 4)) } : {}),
      ...(key === "role"
        ? { permissions: rolePermissions[String(value)] }
        : {}),
    }));
  const create = () => {
    if (busy) return;
    queuedDraft.current=null;
    setError("");
    setNotice("");
    setDraft({
      propertyId: property || overview.properties[0]?.id || "",
      name: "",
      unitId: "",
      systemId:null,zoneId:null,
      responsibleId: "",
      type: "",
      cost: 0,
      status: "active",
      recurrence: "months",
      planYear: new Date().getFullYear(),
      quantity: 1,
      normHours: 0,
      responsibleTeamId: "",
      materials: "",
      qualification: "",
      intervalCount: 1,
      leadDays: 0,
      nextDate: localDay(),
      checklist: "",
      active: true,
      paid: false,
      basePrice: 0,
      hourlyRate: 0,
      tariff: 0,
      initialValue: 0,
        coefficient:1,digits:8,decimalPlaces:3,commissionedOn:localDay(),maxConsumption:null,
      scope: "individual",
      resource: "electricity",
      audience: "all",
      tone: "info",
      published: tab!=='news',
      filters:{buildingIds:[],roles:[],userIds:[]},
      sendNow:false,
      date: localDay(),
      amount: "",
      takeReading: tab === "meters",
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const dto = operationFormDto(tab, draft);
      if (
        tab === "users" &&
        (!hasPermission(user, "permissions.manage") || draft.id === user.id)
      )
        delete dto.permissions;
      const result = await request<{ item: { id: string } }>(
        tab === "users"
          ? `/api/users/${draft.id}`
          : `/api/operations/${tab}${draft.id ? `/${draft.id}` : ""}`,
        token,
        draft.id ? "PUT" : "POST",
        dto,
      );
      await load();
      await onRefresh();
      setDraft((current) => (current === draft ? null : current));
      if (tab === "meters" && (!draft.id||draft.takeReadingAfterSave) && draft.takeReading)
        setReadingMeter(result.item.id);
      setNotice("Изменения сохранены");
    } catch (error) {
      if ((error as {code?:string}).code === "QUEUED_OFFLINE") {
        queuedDraft.current={owner:tokenOwner(token),method:draft.id?'PUT':'POST',path:`/api/operations/${tab}${draft.id?`/${draft.id}`:''}`,body:comparable(operationFormDto(tab,draft))};
        setError("");
        setNotice((error as Error).message);
      } else setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const input = (
    key: string,
    label: string,
    type = "text",
    required = false,
    hint = "",
  ) => (
    <label key={key}>
      <span>
        {label}
        {required ? " *" : ""}
      </span>
      <Input
        type={type}
        required={required}
        min={type === "number" ? 0 : undefined}
        step={type === "number" ? "any" : undefined}
        value={draft?.[key] ?? ""}
        onChange={(event) => change(key, event.target.value)}
      />
      {hint && <small className="field-hint">{hint}</small>}
    </label>
  );
  const area = (key: string, label: string, required = false) => (
    <label className="form-wide" key={key}>
      <span>
        {label}
        {required ? " *" : ""}
      </span>
      <Textarea
        required={required}
        rows={4}
        value={
          Array.isArray(draft?.[key])
            ? draft[key].join("\n")
            : (draft?.[key] ?? "")
        }
        onChange={(event) => change(key, event.target.value)}
      />
    </label>
  );
  const select = (
    key: string,
    label: string,
    options: Record<string, string>,
    required = false,
  ) => (
    <label key={key}>
      <span>
        {label}
        {required ? " *" : ""}
      </span>
      <Select
        required={required}
        value={draft?.[key] ?? ""}
        onChange={(event) => change(key, event.target.value)}
      >
        <option value="">Выберите</option>
        {Object.entries(options).map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </Select>
    </label>
  );
  const check = (key: string, label: string) => (
    <Checkbox
      key={key}
      checked={Boolean(draft?.[key])}
      onChange={(event) => change(key, event.target.checked)}
    >
      {label}
    </Checkbox>
  );
  const units = Object.fromEntries(
    overview.units
      .filter((u) => u.propertyId === draft?.propertyId)
      .map((u) => [
        u.id,
        `${u.building || "Основной корпус"} / ${u.floor} этаж / ${u.number}`,
      ]),
  );
  const workers = Object.fromEntries(
    data.users
      .filter(
        (u) =>
          u.isActive &&
          u.role !== "tenant" &&
          (!u.propertyId || u.propertyId === draft?.propertyId),
      )
      .map((u) => [
        u.id,
        `${u.fullName} · ${specialtyNames[u.specialty] || roleNames[u.role]}`,
      ]),
  );
  const rows = (data[tab as keyof OperationsData] || []).filter(
    (r) =>
      (!property || r.propertyId === property) &&
      `${r.name || r.fullName || ""} ${r.serialNumber || ""} ${r.email || ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const unitName = (id?: string) =>
    overview.units.find((u) => u.id === id)?.number || "Общие зоны";
  return {
    token,
    user,
    overview,
    tickets,
    onRefresh,
    onUnit,
    onTicket,
    initialTab,
    onCreateUser,
    tab,
    setTab,
    data,
    loaded: resource.hasData,
    draft,
    setDraft,
    error,
    setError,
    busy,
    setBusy,
    notice,
    setNotice,
    property,
    setProperty,
    query,
    setQuery,
    readingMeter,
    setReadingMeter,
    load,
    change,
    create,
    save,
    input,
    area,
    select,
    check,
    units,
    workers,
    rows,
    unitName,
  };
}
export type OperationsModel = ReturnType<typeof useOperationsModel>;
