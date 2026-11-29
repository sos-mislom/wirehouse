import { ActionIcon } from "./ActionIcon";
import { useState, type FormEvent } from "react";
import type { EntityDocument } from "../../../../../packages/contracts/src/business-workflows";
import type { AccountingWorkspace } from "../../../../../packages/contracts/src/accounting";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { Button, IconButton, Input, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { FileTransferProgress, useFileTransfer } from "../../ui/FileTransferProgress";
import { sessionIdentity } from "../../platform/session-identity";
import {QUEUED_MESSAGE} from '../../platform/outbox';
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { DocumentTemplateLibrary } from "./DocumentTemplateLibrary";
import "./document-registry.css";
import {
  Feedback,
  Register,
  date,
  downloadDocument,
  openDocument,
  uploadDocument,
  useResource,
} from "./shared";
import { DocumentVersions } from "./DocumentVersions";
const entities = {
  properties: "Объект",
  buildings: "Корпус / строение",
  units: "Помещение",
  equipment: "Оборудование",
  leases: "Договор",
  personal_accounts: "Лицевой счет",
  tickets: "Заявка",
  meters: "Прибор учета",
  maintenance_plans: "ППР",
};
const categories = {
  contract: "Договор",
  act: "Акт",
  instruction: "Инструкция",
  photo: "Фотография",
  other: "Прочее",
};
const categoryLabels = {
  ...categories,
  lease: "Договор",
  appendix: "Приложение",
  invoice: "Счёт",
  payment: "Платёжное поручение",
  receipt: "Чек",
};
export function DocumentRegistry({
  entityType,
  entityId,
  targetDocumentId,
  targetRequestId,
  targetOnly = false,
  onTargetClose,
}: {
  entityType?: keyof typeof entities;
  entityId?: string;
  targetDocumentId?: string;
  targetRequestId?: string;
  targetOnly?: boolean;
  onTargetClose?: () => void;
}) {
  const { session, overview, operations, tickets } = useWorkspace(),
    { token, user } = session;
  const transfer = useFileTransfer(`${sessionIdentity(token)}/documents`);
  const path = targetOnly && targetDocumentId ? `/api/documents/${targetDocumentId}` :
    "/api/documents" +
    (entityType ? `?entityType=${entityType}&entityId=${entityId}` : "");
  const resource = useResource<{ items: EntityDocument[] }>(token, path, {
      items: [],
    }),
    accounts = useResource<AccountingWorkspace>(token, "/api/accounting", {
      sources: [],
      accounts: [],
      statements: [],
      links: [],
    });
  const structure = useResource<{
    buildings: { id: string; propertyId: string; name: string }[];
    maintenancePlans: {id:string;propertyId:string;name:string}[];
  }>(token, "/api/documents/contexts", { buildings: [],maintenancePlans:[] });
  const [category, setCategory] = useState(""),
    [type, setType] = useState<keyof typeof entities>(
      entityType ?? "properties",
    ),
    [links, setLinks] = useState<
      { entityType: keyof typeof entities; entityId: string }[]
    >(entityType && entityId ? [{ entityType, entityId }] : []),
    [selected, setSelected] = useState("");
  const [adding, setAdding] = useState(false),
    [dirty, setDirty] = useState(false);
  const [view, setView] = useState("files");
  const closeAdding = () => {
    setAdding(false);
    setDirty(false);
    setLinks(entityType && entityId ? [{ entityType, entityId }] : []);
  };
  const choices = (kind: keyof typeof entities) =>
    kind === "maintenance_plans" ? structure.data.maintenancePlans.map((r)=>({id:r.id,label:r.name})) : kind === "properties"
      ? overview.properties.map((r) => ({ id: r.id, label: r.name }))
      : kind === "buildings"
        ? structure.data.buildings.map((r) => ({
            id: r.id,
            label: `${overview.properties.find((p) => p.id === r.propertyId)?.name ?? ""} · ${r.name}`,
          }))
        : kind === "units"
          ? overview.units.map((r) => ({
              id: r.id,
              label: `${r.propertyName} · ${r.number}`,
            }))
          : kind === "leases"
            ? overview.leases.map((r) => ({
                id: r.id,
                label: r.contractNumber,
              }))
            : kind === "personal_accounts"
              ? accounts.data.accounts.map((r) => ({
                  id: r.id,
                  label: r.number,
                }))
              : kind === "tickets"
                ? tickets.map((r) => ({
                    id: r.id,
                    label: `${r.number} · ${r.title}`,
                  }))
                : (
                    operations?.[
                      kind === "equipment" ? "equipment" : "meters"
                    ] ?? []
                  ).map((r) => ({ id: r.id, label: String(r.name) }));
  const linkLabel = (l: {
    entityType: keyof typeof entities;
    entityId: string;
  }) =>
    `${entities[l.entityType]} · ${choices(l.entityType).find((r) => r.id === l.entityId)?.label ?? l.entityId}`;
  const doc = resource.data.items.find((d) => d.id === (targetDocumentId ?? selected));
  const closeDocument = () => {
    setSelected("");
    onTargetClose?.();
  };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget,
      v = new FormData(form),
      file = v.get("file");
    if (!(file instanceof File) || !file.size) return;
    void resource.run(async () => {
      try{await transfer.track((progress) => uploadDocument(token, file, links, String(v.get("category")), progress));}
      catch(error){
        if((error as {code?:string}).code==='QUEUED_OFFLINE'){
          // The queue owns the complete file bytes; no server ID is invented.
          form.reset();setDirty(false);setAdding(false);
        }
        throw error;
      }
      form.reset();
      setDirty(false);
      setAdding(false);
    }, "Документ добавлен");
  };
  const documentPanel = doc ? (
    <SidePanel key={targetRequestId ?? doc.id} title={doc.name} onClose={closeDocument}
      placement={targetOnly ? "bottom" : undefined}>
      <Feedback {...resource} />
      <p>{doc.links.map(linkLabel).join("; ")}</p>
      <p className="field-hint">
        {doc.source==="one_c" ? "1С" : "Склад Контур"} · Версия {doc.sourceVersion??doc.version??1} · {doc.accessLevel==="staff" ? "Сотрудникам" : "По правам записи"} · {" "}
        {doc.sizeBytes ? `${(doc.sizeBytes / 1024).toFixed(1)} КБ · ` : ""}
        {date(doc.createdAt)}
      </p>
      {(doc.capturedAt||doc.captureLocalTime)&&<p className="field-hint">Снято: {doc.capturedAt?new Date(doc.capturedAt).toLocaleString("ru-RU"):doc.captureLocalTime?.replace("T"," ")}</p>}
      <div className="mvp-actions">
        {/^(application\/pdf|image\/(jpeg|png|webp))$/.test(doc.mimeType) && (
          <IconButton label="Открыть файл" busy={resource.busy}
            onClick={() => void resource.run(() => openDocument(token, doc.id), "")}>
            <ActionIcon name="document" />
          </IconButton>
        )}
        <IconButton label="Скачать файл" busy={resource.busy}
          onClick={() => void resource.run(() => downloadDocument(token, doc.id, doc.name), "Файл скачан")}>
          <ActionIcon name="download" />
        </IconButton>
      </div>
      <DocumentVersions token={token} document={doc} canWrite={hasPermission(user,"documents.write")} onUpdated={async(document)=>{await resource.load();setSelected(document.id);if(targetOnly)onTargetClose?.();}} />
    </SidePanel>
  ) : targetOnly ? (
    <SidePanel title="Документ" onClose={closeDocument} placement="bottom">
      {resource.loading ? <p role="status">Загрузка документа…</p> :
        <Feedback error={resource.error || "Документ недоступен. Возможно, изменились права доступа."} />}
    </SidePanel>
  ) : null;
  if (targetOnly) return documentPanel;
  return (
    <div className="business-stack">
      <Feedback {...resource} />
      <WorkspaceTabs
        label="Документы и шаблоны"
        items={[
          { id: "files", label: "Файлы", count: resource.data.items.length },
          { id: "templates", label: "Шаблоны" },
        ]}
        value={view}
        onChange={setView}
      />
      {view === "templates" ? (
        <DocumentTemplateLibrary
          entityType={entityType}
          entityId={entityId}
          onAttached={() => {
            void resource.load();
            setView("files");
          }}
        />
      ) : (
        <>
          <Register
            title="Документы"
            action={
              hasPermission(user, "documents.write") && (
                <IconButton
                  label="Добавить документ"
                  variant="primary"
                  onClick={() => setAdding(true)}
                >
                  <ActionIcon name="plus" />
                </IconButton>
              )
            }
            rows={resource.data.items.filter(
              (d) => !category || d.category === category,
            )}
            searchText={(d) => `${d.name} ${d.source==="one_c"?"1С":"Склад Контур"} ${d.version??1} ${d.accessLevel==="staff"?"Сотрудникам":""} ${d.links.map(linkLabel).join(" ")}`}
            selectedId={selected}
            onSelect={(d) => setSelected(d.id)}
            columns={[
              {
                key: "name",
                label: "Название",
                render: (d) => <strong>{d.name}</strong>,
              },
              {
                key: "category",
                label: "Категория",
                render: (d) =>
                  categoryLabels[d.category as keyof typeof categoryLabels] ??
                  d.category,
                optional: true,
              },
              {
                key: "links",
                label: "Связи",
                render: (d) =>
                  d.links.map((l) => <small key={l.id}>{linkLabel(l)}</small>),
              },
              {
                key:"version",label:"Источник / версия",render:(d)=><span>{d.source==="one_c"?"1С":"Склад Контур"} · {d.version??1}</span>, optional:true,
              },
              {
                key: "date",
                label: "Добавлен",
                render: (d) => (
                  <time className="document-record-date" dateTime={d.createdAt}>
                    {date(d.createdAt)}
                  </time>
                ),
                optional: true,
              },
            ]}
            filtersActive={Boolean(category)}
            filters={
              <label>
                Категория
                <Select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <option value="">Все</option>
                  {Object.entries(categoryLabels).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </label>
            }
          />
        </>
      )}
      {documentPanel}
      {hasPermission(user, "documents.write") && adding && (
        <SidePanel
          title="Добавить документ"
          onClose={closeAdding}
          busy={resource.busy}
          dirty={dirty}
        >
          <Feedback {...resource} />
          {resource.notice===QUEUED_MESSAGE&&<p className="notice" role="status">Сохранено на телефоне. Отправится при подключении.</p>}
          <form
            className="form-grid"
            onSubmit={submit}
            onChange={() => setDirty(true)}
          >
            {!entityType && (
              <>
                <label>
                  Привязать к
                  <Select
                    value={type}
                    onChange={(e) =>
                      setType(e.target.value as keyof typeof entities)
                    }
                  >
                    {Object.entries(entities).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  Запись
                  <Select
                    value=""
                    onChange={(e) => {
                      if (
                        e.target.value &&
                        !links.some(
                          (l) =>
                            l.entityType === type &&
                            l.entityId === e.target.value,
                        )
                      )
                        setLinks([
                          ...links,
                          { entityType: type, entityId: e.target.value },
                        ]);
                    }}
                  >
                    <option value="">Добавить связь</option>
                    {choices(type).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                </label>
              </>
            )}
            <div className="form-span-full">
              {links.map((l, i) => (
                <div className="mvp-actions" key={l.entityType + l.entityId}>
                  <span>{linkLabel(l)}</span>
                  {!entityType && (
                    <IconButton
                      label="Убрать связь"
                      onClick={() => setLinks(links.filter((_, j) => i !== j))}
                    >
                      <ActionIcon name="close" />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>
            <label>
              Категория
              <Select name="category">
                {Object.entries(categories).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </label>
            <label className="business-file">
              Файл, до 12 МБ
              <Input
                name="file"
                type="file"
                required
                accept=".pdf,.docx,.xlsx,.txt,.dxf,image/jpeg,image/png,image/webp"
              />
            </label>
            <FileTransferProgress state={transfer.state} />
            <Button
              type="submit"
              variant="primary"
              busy={resource.busy}
              disabled={!links.length}
            >
              {transfer.state?.stage === "failed" ? "Повторить отправку" : "Добавить документ"}
            </Button>
          </form>
        </SidePanel>
      )}
    </div>
  );
}
