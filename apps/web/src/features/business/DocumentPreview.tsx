import { useEffect, useRef, useState } from "react";
import type { EntityDocument } from "../../../../../packages/contracts/src/business-workflows";
import { FilePreviewContent } from "../../platform/file-preview";
import { Button } from "../../ui";
import { fetchDocumentBlob } from "./shared";

export function DocumentPreview({ token, document }: { token: string; document: EntityDocument }) {
  const [blob, setBlob] = useState<Blob>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The parent keys this preview by session and document version. Token renewal
  // within that session should not interrupt someone reading a long document.
  const credential = useRef(token);
  credential.current = token;

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void fetchDocumentBlob(credential.current, document.id, controller.signal)
      .then(value => {
        if (!controller.signal.aborted) setBlob(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [document.id, attempt]);

  if (failed) return <div className="mvp-actions">
    <span role="alert">Не удалось загрузить файл.</span>
    <Button onClick={() => setAttempt(value => value + 1)}>Повторить</Button>
  </div>;
  if (!blob) return <div className="file-preview-skeleton" role="status" aria-label="Загрузка файла" />;
  return <FilePreviewContent blob={blob} fileName={document.name} />;
}
