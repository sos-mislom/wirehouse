import { formatDateTime } from "../shared/format";
import type { Locale } from "../projectData";

export function MessageTime({ at, locale }: { at: string; locale: Locale }) {
  return (
    <small className="conversation-meta conversation-time">
      <time
        dateTime={at}
        title={formatDateTime(at, locale)}
        aria-label={formatDateTime(at, locale)}
      >
        {new Intl.DateTimeFormat(locale, {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(at))}
      </time>
    </small>
  );
}
