import { useState } from "react";
import type { EntityDocument } from "../../../../../packages/contracts/src/business-workflows";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { useLiveQuery } from "../../realtime/RealtimeContext";
import { Button, Input, Select } from "../../ui";
import {
  Feedback,
  fetchDocumentBlob,
  openDocument,
  uploadDocument,
} from "../business/shared";
import { ProtectedFileThumbnail } from "../../ui/ProtectedFileThumbnail";
import type { DocumentPin, Inspection } from "./model";

/** Return the selected immutable version rather than looking up the current version at submit. */
export function selectedDocument(form: FormData) {
  const raw = String(form.get("document") ?? "");
  return raw
    ? (JSON.parse(raw) as { documentId: string; version: number })
    : null;
}

export function DocumentPicker({
  item,
  category,
  onBusy,
}: {
  item: Inspection;
  category: "act" | "photo";
  onBusy: (busy: boolean) => void;
}) {
  const { session } = useWorkspace();
  const [selected, setSelected] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const leaseDocs = useLiveQuery(
    session.token,
    `/api/documents?entityType=leases&entityId=${encodeURIComponent(item.leaseId)}`,
    { items: [] as EntityDocument[] },
  );
  const unitDocs = useLiveQuery(
    session.token,
    `/api/documents?entityType=units&entityId=${encodeURIComponent(item.unitId)}`,
    { items: [] as EntityDocument[] },
    { enabled: category === "photo" },
  );
  const docs = [
    ...new Map(
      [...leaseDocs.data.items, ...unitDocs.data.items]
        .filter(
          (doc) =>
            doc.category === category &&
            (category !== "photo" || doc.mimeType.startsWith("image/")),
        )
        .map((doc) => [doc.id, doc]),
    ).values(),
  ];
  async function upload(file: File) {
    setError("");
    setUploading(true);
    onBusy(true);
    try {
      const { item: uploaded } = await uploadDocument(
        session.token,
        file,
        [{ entityType: "leases", entityId: item.leaseId }],
        category,
      );
      const refreshed = await leaseDocs.load();
      const doc = refreshed?.items.find((doc) => doc.id === uploaded.id);
      if (!doc)
        throw new Error("Файл загружен. Обновите список документов договора.");
      setSelected(
        JSON.stringify({ documentId: doc.id, version: doc.version ?? 1 }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
      onBusy(false);
    }
  }
  return (
    <fieldset>
      <legend>
        {category === "act" ? "Подписанный акт" : "Фото замечания"}
      </legend>
      <label>
        Документ из реестра
        <Select
          name="document"
          required={category === "act"}
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">
            {category === "act" ? "Выберите акт договора" : "Без фотографии"}
          </option>
          {docs.map((doc) => (
            <option
              key={doc.id}
              value={JSON.stringify({
                documentId: doc.id,
                version: doc.version ?? 1,
              })}
            >
              {doc.name} · версия {doc.version ?? 1}
            </option>
          ))}
        </Select>
      </label>
      {hasPermission(session.user, "documents.write") && (
        <label>
          Загрузить в реестр
          <Input
            type="file"
            disabled={uploading}
            accept={
              category === "photo"
                ? "image/jpeg,image/png,image/webp"
                : ".pdf,.docx,.xlsx,image/jpeg,image/png"
            }
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void upload(file);
            }}
          />
        </label>
      )}
      {uploading && <p role="status">Загружаем файл…</p>}
      <Feedback error={error || leaseDocs.error || unitDocs.error} />
    </fieldset>
  );
}

export function PinnedDocument({
  pin,
  photo = false,
}: {
  pin: DocumentPin;
  photo?: boolean;
}) {
  const { session } = useWorkspace();
  const [error, setError] = useState("");
  const open = () => {
    setError("");
    void openDocument(session.token, pin.documentId).catch((e) =>
      setError(e.message),
    );
  };
  return (
    <div>
      {photo && (
        <ProtectedFileThumbnail
          identity={session.user.id + ":" + pin.documentId}
          name={pin.name}
          load={() => fetchDocumentBlob(session.token, pin.documentId)}
          onOpen={open}
        />
      )}
      {photo ? <span>{pin.name} · {pin.source === "one_c" ? "1С" : "bytrix"} · версия {pin.version}</span> :
        <Button variant="text" onClick={open}>
          {pin.name} · {pin.source === "one_c" ? "1С" : "bytrix"} · версия {pin.version}
        </Button>}
      <Feedback error={error} />
    </div>
  );
}
