import type {
  EntityDocument,
  TicketWorkflow,
} from "../../../../../packages/contracts/src/business-workflows";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconButton, Input } from "../../ui";
import { ActionIcon } from "./shared";
import { cameraAccept } from "../../platform/photo";
import { isNativeApp } from "../../platform/native";
import { PhotoSourceSheet } from "../../platform/PhotoSourceSheet";
import { ProtectedFileThumbnail } from "../../ui/ProtectedFileThumbnail";
import { useWorkspace } from "../../app/WorkspaceContext";
import { fetchDocumentBlob } from "./shared";
export function TicketWorkPhotos({
  workflow: w,
  documents,
  canUpload,
  busy,
  onUpload,
  onDownload,
  pending = null,
}: {
  workflow: Omit<TicketWorkflow, "amount"> & { amount: number | null };
  documents: EntityDocument[];
  canUpload: boolean;
  busy: boolean;
  onUpload: (file: File, phase: string) => void;
  onDownload: (document: EntityDocument) => void;
  /** A photo being sent right now: shown in its block with the progress line. */
  pending?: { phase: string; file: File; progress: ReactNode } | null;
}) {
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (!pending?.file.type.startsWith("image/")) return setPreview("");
    const url = URL.createObjectURL(pending.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pending?.file]);
  const { session } = useWorkspace();
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const cameraInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const [sourcePhase, setSourcePhase] = useState<string | null>(null);
  const photos = documents.filter(
      (d) =>
        d.category === "photo" &&
        d.links.some(
          (link) =>
            link.entityType === "tickets" &&
            link.entityId === w.ticketId &&
            ["before", "after"].includes(link.phase ?? ""),
        ),
    ),
    open = [
      "registered",
      "assigned",
      "awaiting_approval",
      "in_progress",
      "paused",
    ].includes(w.state);
  const current = (doc: EntityDocument, phase: string) =>
    doc.links.some(
      (l) =>
        l.entityType === "tickets" &&
        l.entityId === w.ticketId &&
        l.phase === phase &&
        l.revision === (phase === "before" ? w.termsVersion : w.resultVersion),
    );
  const older = photos.filter(
    (d) => !["before", "after"].some((phase) => current(d, phase)),
  );
  const files = (items: EntityDocument[]) => (
    <div className="work-proof-files">
      {items.map((d) => (
        <div className="work-proof-file" key={d.id}>
          <ProtectedFileThumbnail identity={`${session.user.id}/${d.id}/${d.version}`} name={d.name}
            load={() => fetchDocumentBlob(session.token, d.id)} onOpen={() => onDownload(d)} />
          <span>{d.name}</span>
        </div>
      ))}
    </div>
  );
  return (
    <section className="ticket-work-photos">
      <h3>
        Фотографии работ <small>{photos.length}</small>
      </h3>
      <div className="work-proof-grid">
        {["before", "after"].map((phase) => {
          const items = photos.filter((d) => current(d, phase)),
            upload =
              canUpload &&
              open &&
              (phase === "before" ||
                ["in_progress", "paused"].includes(w.state));
          return (
            <section key={phase}>
              <div className="work-proof-heading">
                <div>
                  <h4>
                    {phase === "before" ? "До начала работ" : "Результат работ"}
                  </h4>
                  <small>
                    {(
                      phase === "before"
                        ? w.requireBeforePhoto
                        : w.requireAfterPhoto
                    )
                      ? "Обязательно"
                      : "По желанию"}
                  </small>
                </div>
                {upload && (
                  <IconButton
                    label={
                      phase === "before"
                        ? "Добавить фото до начала работ"
                        : "Добавить фото результата"
                    }
                    disabled={busy}
                    onClick={() =>
                      isNativeApp
                        ? setSourcePhase(phase)
                        : fileInputs.current[phase]?.click()
                    }
                  >
                    <ActionIcon name="plus" />
                  </IconButton>
                )}
              </div>
              {items.length ? files(items) : pending?.phase !== phase && (
                <p className="field-hint">Фотографий пока нет.</p>
              )}
              {pending?.phase === phase && (
                <div className="work-proof-pending">
                  {preview && <img src={preview} alt="" />}
                  {pending.progress}
                </div>
              )}
              {upload && (
                <Input
                  type="file"
                  hidden
                  className="ticket-hidden-file"
                  ref={(element) => {
                    fileInputs.current[phase] = element;
                  }}
                  accept={cameraAccept("image/jpeg,image/png,image/webp")}
                  disabled={busy}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    if (file) onUpload(file, phase);
                    e.currentTarget.value = "";
                  }}
                />
              )}
              {upload && isNativeApp && (
                <Input
                  type="file"
                  hidden
                  ref={(element) => {
                    cameraInputs.current[phase] = element;
                  }}
                  accept={cameraAccept("image/jpeg,image/png,image/webp")}
                  capture="environment"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) onUpload(file, phase);
                    event.currentTarget.value = "";
                  }}
                />
              )}
            </section>
          );
        })}
      </div>
      {sourcePhase && (
        <PhotoSourceSheet
          onClose={() => setSourcePhase(null)}
          onChoose={(source) => {
            const target = source === "camera" ? cameraInputs : fileInputs;
            target.current[sourcePhase]?.click();
          }}
        />
      )}
      {older.length > 0 && (
        <section className="ticket-older-photos">
          <h4>
            Предыдущие фотографии <small>{older.length}</small>
          </h4>
          {files(older)}
        </section>
      )}
    </section>
  );
}
