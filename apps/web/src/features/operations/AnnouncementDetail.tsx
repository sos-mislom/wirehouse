import { DismissibleMessage } from "../../ui";
import { useEffect, useState } from "react";
import { apiRequest } from "../../api/client";
import { SidePanel } from "../../ui/SidePanel";
import { formatDateTime } from "../../shared/format";
import "./announcement-audience.css";

export function AnnouncementDetail({
  token,
  id,
  onClose,
}: {
  token: string;
  id: string;
  onClose: () => void;
}) {
  const [item, setItem] = useState<{
    name: string;
    content: string;
    publishedAt?: string;
    createdAt: string;
  }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    setItem(undefined);
    setError("");
    void apiRequest<{ item: NonNullable<typeof item> }>(
      `/api/announcements/${encodeURIComponent(id)}`,
      { token, signal: abort.signal },
    )
      .then((r) => setItem(r.item))
      .catch((e) => {
        if (!abort.signal.aborted) setError((e as Error).message);
      });
    return () => abort.abort();
  }, [token, id]);
  return (
    <SidePanel title={item?.name ?? "Объявление"} onClose={onClose}>
      {error ? (
        <DismissibleMessage message={error} className="notice notice--error" role="alert" />
      ) : item ? (
        <>
          <p className="field-hint">
            {formatDateTime(item.publishedAt ?? item.createdAt, "ru")}
          </p>
          <div className="announcement-detail__content">{item.content}</div>
        </>
      ) : (
        <p role="status">Загружаем объявление…</p>
      )}
    </SidePanel>
  );
}
