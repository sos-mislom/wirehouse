import { useEffect, useRef, useState } from "react";
import type { UploadProgress } from "../api/upload-transport";
import { Button } from "../ui";
import "./file-transfer-progress.css";

type Transfer = {
  stage: "preparing" | "sending" | "failed";
  progress?: UploadProgress;
};
export function useFileTransfer(scope: string) {
  const current = useRef(scope);
  current.current = scope;
  const [state, setState] = useState<{
    scope: string;
    transfer: Transfer;
  } | null>(null);
  useEffect(() => {
    setState(null);
  }, [scope]);
  const track = async <T,>(
    operation: (progress: (value: UploadProgress) => void) => Promise<T>,
  ) => {
    const owner = scope;
    setState({ scope: owner, transfer: { stage: "preparing" } });
    try {
      const result = await operation((progress) => {
        if (current.current === owner)
          setState({ scope: owner, transfer: { stage: "sending", progress } });
      });
      if (current.current === owner) setState(null);
      return result;
    } catch (error) {
      if (current.current === owner)
        setState((previous) =>
          (error as { code?: string }).code === "QUEUED_OFFLINE"
            ? null
            : {
                scope: owner,
                transfer: { ...previous?.transfer, stage: "failed" },
              },
        );
      throw error;
    }
  };
  return {
    track,
    state: state?.scope === scope ? state.transfer : null,
    reset: () => setState(null),
  };
}

export function FileTransferProgress({
  state,
  onRetry,
}: {
  state: Transfer | null;
  onRetry?: () => void;
}) {
  if (!state || (state.stage === "failed" && !onRetry)) return null;
  const progress = state.progress;
  const percent = progress
    ? Math.floor((progress.loaded / progress.total) * 100)
    : undefined;
  return (
    <div className="file-transfer-progress form-span-full" aria-live="polite">
      {state.stage === "failed" ? (
        onRetry && <Button onClick={onRetry}>Повторить отправку</Button>
      ) : (
        <>
          <span>
            {state.stage === "preparing"
              ? "Подготовка файла…"
              : percent === 100
                ? "Файл передан. Сохраняем…"
                : `Отправляем файл · ${percent}%`}
          </span>
          <progress
            aria-label="Передача файла"
            max={progress?.total ?? 1}
            value={progress?.loaded}
          />
        </>
      )}
    </div>
  );
}
