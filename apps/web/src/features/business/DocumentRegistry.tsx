import { DismissibleMessage } from "../../ui";
import { ActionIcon } from "./ActionIcon";
import { lazy, Suspense, useState, type FormEvent } from "react";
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
  uploadDocument,
  useResource,
} from "./shared";
import { DocumentVersions } from "./DocumentVersions";
import {
  documentEntities as entities,
  documentUploadCategories as categories,
  documentCategoryLabels as categoryLabels,
} from "../../../../../packages/contracts/src/document-labels";

const DocumentPreview = lazy(() => import("./DocumentPreview").then(module => ({ default: module.DocumentPreview })));
export function DocumentRegistry({
  entityType,
  entityId,
  includeInstructions = false,
  targetDocumentId,
  targetRequestId,
  targetOnly = false,
  onTargetClose,
}: {
  entityType?: keyof typeof entities;
  entityId?: string;
  includeInstructions?: boolean;
  targetDocumentId?: string;
  targetRequestId?: string;
  targetOnly?: boolean;
  onTargetClose?: () => void;
}) {
  const { session, overview, operations, tickets } = useWorkspace(),
    isTenant = session.user.role === "tenant",
    { token, user } = session;
  const transfer = useFileTransfer(`${sessionIdentity(token)}/documents`);
  const path = targetOnly && targetDocumentId ? `/api/documents/${targetDocumentId}` :
    "/api/documents" +
    (entityType ? `?entityType=${entityType}&entityId=${entityId}` : "") +
    (entityType === "tickets" && includeInstructions ? "&includeInstructions=1" : "");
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
  const [fileName, setFileName] = useState("");
  const [view, setView] = useState("files");
  const closeAdding = () => {
    setAdding(false);
    setDirty(false);
    setFileName("");
    setType(entityType ?? "properties");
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
          form.reset();closeAdding();
        }
        throw error;
      }
      form.reset();
      closeAdding();
    }, "Документ добавлен");
  };
  const documentPanel = doc ? (
    <SidePanel key={targetRequestId ?? doc.id} title={doc.name} onClose={closeDocument}
      placement={targetOnly ? "bottom" : undefined}>
      <Feedback {...resource} />
      <p>{doc.links.map(linkLabel).join("; ")}</p>
      <p className="field-hint">
        {!isTenant && <>{doc.source==="one_c" ? "1С" : "bytrix"} · Версия {doc.sourceVersion??doc.version??1} · {doc.accessLevel==="staff" ? "Сотрудникам" : "По правам записи"} · {" "}</>}
        {doc.sizeBytes ? `${(doc.sizeBytes / 1024).toFixed(1)} КБ · ` : ""}
        {date(doc.createdAt)}{doc.authorName ? " · " + doc.authorName : ""}
      </p>
      {(doc.capturedAt||doc.captureLocalTime)&&<p className="field-hint">Снято: {doc.capturedAt?new Date(doc.capturedAt).toLocaleString("ru-RU"):doc.captureLocalTime?.replace("T"," ")}</p>}
      <Suspense fallback={<p role="status">Загрузка файла…</p>}>
        <DocumentPreview key={`${sessionIdentity(token)}/${doc.id}/${doc.version}`} token={token} document={doc} />
      </Suspense>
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
            empty={hasPermission(user, "documents.write")
              ? "Документов пока нет. Добавьте первый кнопкой «+»."
              : "Документов пока нет. Здесь появятся договоры, акты и другие файлы по вашему помещению."}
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
              (d) =>
                (!category || d.category === category) &&
                // A tenant's photos from tickets stay in the ticket; here the
                // tenant sees contracts, acts and other paperwork.
                !(
                  isTenant &&
                  !entityType &&
                  d.category === "photo" &&
                  d.links.length > 0 &&
                  d.links.every((l) => l.entityType === "tickets")
                ),
            )}
            searchText={(d) => [
              d.name, d.category, categoryLabels[d.category as keyof typeof categoryLabels],
              d.authorName, d.source === "one_c" ? "1С" : "bytrix", d.version ?? 1, d.sourceVersion,
              d.accessLevel === "staff" ? "Сотрудникам" : "По правам записи",
              d.createdAt, date(d.createdAt), d.issuedOn, ...d.links.map(linkLabel),
            ].join(" ")}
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
              // Accounting source and revision are bookkeeping details for staff.
              ...(isTenant ? [] : [{
                key:"version",label:"Источник / версия",render:(d: (typeof resource.data.items)[number])=><span>{d.source==="one_c"?"1С":"bytrix"} · {d.version??1}</span>, optional:true,
              }]),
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
          {resource.notice===QUEUED_MESSAGE&&<DismissibleMessage message="Сохранено на телефоне. Отправится при подключении." className="notice" role="status" />}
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
            {links.length > 0 && <div className="form-span-full document-upload-links">
              {links.map((l, i) => (
                <div className="mvp-actions" key={l.entityType + l.entityId}>
                  <span>{linkLabel(l)}</span>
                  {!entityType && (
                    <IconButton
                      label="Убрать связь"
                      onClick={() => {
                        setLinks(links.filter((_, j) => i !== j));
                        setDirty(true);
                      }}
                    >
                      <ActionIcon name="close" />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>}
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
            <label className="business-file form-span-full">
              Файл, до 12 МБ
              <span className="document-file-picker">
                <ActionIcon name="upload" />
                <span>{fileName || "Выбрать файл"}</span>
                <Input
                  name="file"
                  type="file"
                  required
                  aria-label="Выбрать файл"
                  onChange={(event) => setFileName(event.target.files?.[0]?.name ?? "")}
                  accept=".pdf,.docx,.xlsx,.txt,.dxf,image/jpeg,image/png,image/webp"
                />
              </span>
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
