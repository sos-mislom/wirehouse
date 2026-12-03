import { useEffect, useState } from "react";
import { authenticatedFetch } from "../../../../api/client";
import type { PlanPreview } from "./plan-preview";

export function usePlanThumbnail(token: string, plan: PlanPreview | undefined) {
  const key = plan?.thumbnailAvailable
    ? `${plan.id}:${plan.version}:${plan.updatedAt}`
    : "";
  const [state, setState] = useState<{
    token: string;
    plan?: PlanPreview;
    url: string;
    failed: boolean;
  }>({ token: "", url: "", failed: false });
  useEffect(() => {
    if (!key || !plan) return;
    const controller = new AbortController();
    let active = true,
      objectUrl = "";
    void authenticatedFetch(`/api/floorplans/${plan.id}/thumbnail.svg`, token, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (
          !response.ok ||
          !response.headers.get("content-type")?.includes("image/svg+xml")
        )
          throw Error("THUMBNAIL_UNAVAILABLE");
        const blob = await response.blob();
        if (blob.size > 64 * 1024) throw Error("THUMBNAIL_TOO_LARGE");
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ token, plan, url: objectUrl, failed: false });
      })
      .catch(() => {
        if (active && !controller.signal.aborted)
          setState({ token, plan, url: "", failed: true });
      });
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, key, plan]);
  return state.token === token && state.plan === plan
    ? state
    : { url: "", failed: false };
}
