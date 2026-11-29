import { useRef, useState } from "react";
import { apiRequest, runtimeApiBase } from "../../api/client";
import { deliverFile, isNativeApp } from "../../platform/native";
import { prepareUpload } from "../../platform/photo";
import {readPhotoCapture} from "../../platform/photo-metadata";
import type { UploadProgress } from "../../api/upload-transport";
import { QUEUED_MESSAGE } from "../../platform/outbox";
import { useLiveQuery } from "../../realtime/RealtimeContext";
export function useResource<T>(token: string, path: string, initial: T) {
  const mutationPending = useRef(false);
  const query = useLiveQuery(token, path, initial);
  const { data, load } = query;
  const loading = query.loading && !query.hasData;
  const [failure, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const error = failure || query.error;
  const run = async (fn: () => Promise<unknown>, message = "Сохранено") => {
    if (mutationPending.current) return false;
    mutationPending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      await load();
      setNotice(message);
      return true;
    } catch (e) {
      // Saved for sending later: not an error, but the change is not applied yet.
      if ((e as { code?: string }).code === "QUEUED_OFFLINE")
        setNotice((e as Error).message);
      else setError((e as Error).message);
      return false;
    } finally {
      mutationPending.current = false;
      setBusy(false);
    }
  };
  return { data, load, error, setError, notice, setNotice, busy, loading, refreshing: query.loading, run };
}

export function Feedback({
  error,
  notice,
  loading,
}: {
  error?: string;
  notice?: string;
  loading?: boolean;
}) {
  return (
    <>
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
      {notice && notice !== QUEUED_MESSAGE && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {loading && (
        <p className="field-hint" role="status">
          Загружаем данные…
        </p>
      )}
    </>
  );
}
export { ActionIcon } from "./ActionIcon";
export { Register } from "./Register";
export { Disclosure } from "../../ui/Disclosure";
export async function uploadDocument(
  token: string,
  original: File,
  links: { entityType: string; entityId: string; phase?: string }[],
  category = "other",
  onUploadProgress?: (progress: UploadProgress) => void,
) {
  const upload = await prepareDocumentUpload(original);
  return apiRequest<{ item: { id: string } }>("/api/documents", {
    token,
    method: "POST",
    onUploadProgress,
    body: {
      ...upload,
      name: upload.fileName,
      links: links.map((l) => ({ ...l, phase: l.phase ?? "general" })),
      category,
    },
  });
}
export async function prepareDocumentUpload(original: File) {
  const capture = await readPhotoCapture(original);
  const file = await prepareUpload(original);
  if (file.size > 12 * 1024 * 1024) throw new Error("Файл больше 12 МБ");
  const contentBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.readAsDataURL(file);
  });
  return { fileName: file.name, mimeType: file.type || "application/octet-stream", contentBase64, ...capture };
}
export async function downloadDocument(
  token: string,
  id: string,
  name: string,
) {
  const grant=await apiRequest<{url:string}>(`/api/documents/${id}/access`,{token,method:"POST",body:{}});
  const res = await fetch(`${runtimeApiBase}${grant.url}`,{signal:AbortSignal.timeout(30000),referrerPolicy:"no-referrer"});
  if (!res.ok)
    throw new Error("Не удалось получить файл. Обновите список документов.");
  await deliverFile(await res.blob(), name);
}
export async function uploadDocumentVersion(token:string, original:File,document:import("../../../../../packages/contracts/src/business-workflows").EntityDocument,reason:string,onUploadProgress?:(value:UploadProgress)=>void) {
  const upload=await prepareDocumentUpload(original);
  return apiRequest<{item:import("../../../../../packages/contracts/src/business-workflows").EntityDocument}>(`/api/documents/${document.id}/versions`,{token,method:"POST",onUploadProgress,body:{...upload,name:upload.fileName,category:document.category,accessLevel:document.accessLevel??"context",updatedAt:document.updatedAt,reason}});
}
export async function openDocument(token: string, id: string) {
  const preview = isNativeApp ? null : window.open("about:blank", "_blank");
  if (preview) preview.opener = null;
  try {
      const grant=await apiRequest<{url:string}>(`/api/documents/${id}/access`,{token,method:"POST",body:{}});
      const response = await fetch(`${runtimeApiBase}${grant.url}`,{signal:AbortSignal.timeout(30000),referrerPolicy:"no-referrer"});
    if (!response.ok) throw new Error("Не удалось открыть документ");
    const blob = await response.blob();
    if (!/^(application\/pdf|image\/(jpeg|png|webp))$/.test(blob.type))
      throw new Error("Этот формат нужно скачать и открыть в приложении");
    if (isNativeApp) {
      const extension =
        blob.type === "application/pdf" ? "pdf" : blob.type.split("/")[1];
      await deliverFile(blob, `Документ.${extension}`, { preferPreview: true });
      return;
    }
    const url = URL.createObjectURL(blob);
    if (preview) preview.location.href = url;
    else {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      link.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (error) {
    preview?.close();
    throw error;
  }
}
export const date = (v: string | null) =>
  v ? new Date(v).toLocaleDateString("ru-RU") : "—";
export const money = (v: number) =>
  new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 2,
  }).format(v);
