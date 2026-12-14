import { useWorkspace } from "../../app/WorkspaceContext";
import { useRef, useState } from "react";
import { FileTransferProgress, useFileTransfer } from "../../ui/FileTransferProgress";
import { sessionIdentity } from "../../platform/session-identity";
import { ActionIcon } from "../business/ActionIcon";
import {
  formatDateTime,
  formatFileSize,
  supportedFileHint,
} from "../../shared/format";
import { type Ticket } from "../../shared/types";
import { IconButton, Input } from "../../ui";
import { ProtectedFileThumbnail } from "../../ui/ProtectedFileThumbnail";
import { authenticatedFetch } from "../../api/client";
export function TicketAttachmentBlock({
  ticket,
  title,
}: {
  ticket: Ticket;
  title?: string;
}) {
  const uploadInput = useRef<HTMLInputElement>(null);
  const {
    locale,
    ticketAttachments,
    busyAction,
    handleTicketAttachmentUpload,
    openTicketAttachment,
    session,
    deleteTicketAttachment,
    t,
  } = useWorkspace();
  const scope = `${sessionIdentity(session.token)}/${ticket.id}`;
  const transfer = useFileTransfer(scope);
  const [pending, setPending] = useState<{scope:string;file:File}|null>(null);
  const upload = (file: File) => {
    setPending({scope,file});
    void transfer.track(async (progress) => {
      if (!await handleTicketAttachmentUpload(ticket.id, file, progress))
        throw new Error("Не удалось отправить файл");
      setPending(null);
    }).catch(() => {}); // The shared action already presents the real error.
  };
  return (
    <div className="attachment-block">
      <div className="attachment-head">
        <div>
          <h3>
            {title ??
              (locale === "ru" ? "Фото и файлы заявки" : "Ticket files")}
          </h3>
          <span>
            {ticketAttachments.length} ·{" "}
            {formatFileSize(
              ticketAttachments.reduce(
                (total, item) => total + item.sizeBytes,
                0,
              ),
              locale,
            )}
          </span>
        </div>
        <div className="attachment-upload">
          <IconButton
            label={locale === "ru" ? "Прикрепить файл" : "Attach file"}
            disabled={busyAction === `ticket-attachment-upload-${ticket.id}`}
            onClick={() => uploadInput.current?.click()}
          >
            <ActionIcon name="upload" />
          </IconButton>
          <Input
            hidden
            ref={uploadInput}
            className="ticket-hidden-file"
            accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv"
            disabled={busyAction === `ticket-attachment-upload-${ticket.id}`}
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              event.target.value = "";
              if(file)upload(file);
            }}
            type="file"
          />
        </div>
        <small className="attachment-hint">
          {supportedFileHint(locale)} · до 100 МБ на файл
        </small>
      </div>
      <FileTransferProgress state={transfer.state} onRetry={() => {
        if(pending?.scope===scope)upload(pending.file);
      }} />
      {ticketAttachments.length > 0 ? (
        <div className="attachment-grid">
          {ticketAttachments.map((item) => (
            <article
              className={`attachment-card attachment-card--${item.mediaType}`}
              key={item.id}
            >
              {item.mediaType === "image" && <ProtectedFileThumbnail identity={`${session.user.id}/${item.id}`} name={item.fileName}
                load={async () => {
                  const response = await authenticatedFetch(`/api/tickets/${ticket.id}/attachments/${item.id}`, session.token);
                  if (!response.ok) throw new Error("Не удалось открыть фотографию");
                  return response.blob();
                }} onOpen={() => void openTicketAttachment(ticket.id, item)} />}
              <div className="ticket-file-info">
                <strong>{item.fileName}</strong>
                <small>
                  {formatFileSize(item.sizeBytes, locale)} ·{" "}
                  {formatDateTime(item.createdAt, locale)}
                </small>
                <small>{item.uploadedByName ?? "—"}</small>
              </div>
              <div className="ticket-file-actions">
                {item.mediaType !== "image" && <IconButton
                  label={`${locale === "ru" ? "Открыть файл" : "Open file"} ${item.fileName}`}
                  className="attachment-preview"
                  onClick={() => void openTicketAttachment(ticket.id, item)}
                  type="button"
                >
                  <ActionIcon name="document" />
                </IconButton>}
                {session &&
                (["admin", "manager"].includes(session.user.role) ||
                  item.uploadedBy === session.user.id) ? (
                  <IconButton
                    label={`${t.actions.delete}: ${item.fileName}`}
                    className="text-button text-button--danger"
                    onClick={() =>
                      void deleteTicketAttachment(ticket.id, item.id)
                    }
                    type="button"
                  >
                    <ActionIcon name="delete" />
                  </IconButton>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          {locale === "ru"
            ? "Файлы к заявке еще не прикреплены."
            : "No ticket files yet."}
        </div>
      )}
    </div>
  );
}
