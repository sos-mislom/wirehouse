import type { LocalCommentState } from "../shared/optimistic-comments";

export function PendingCommentStatus({ comment, onRetry, locale }: {
  comment: LocalCommentState;
  onRetry: (clientId: string) => void;
  locale: string;
}) {
  if (!comment.clientStatus || comment.clientStatus === "sent") return null;
  return <small className={`conversation-send-state conversation-send-state--${comment.clientStatus}`} role="status">
    {comment.clientStatus === "failed" ? <>
      {locale === "ru" ? "Не отправлено" : "Not sent"}
      <button type="button" onClick={() => comment.clientId && onRetry(comment.clientId!)}>
        {locale === "ru" ? "Повторить" : "Retry"}
      </button>
    </> : comment.clientStatus === "queued" ? (locale === "ru" ? "В очереди" : "Queued") : (locale === "ru" ? "Отправка…" : "Sending…")}
  </small>;
}
