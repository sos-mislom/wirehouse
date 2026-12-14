import { useEffect, useState } from "react";
import { apiRequest } from "../../api/client";

/**
 * Number of open "needs attention" system signals, for the admin's menu badge
 * and dashboard notice. Refreshes every minute while the page is visible.
 */
export function useOpenIncidents(token: string, enabled: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return setCount(0);
    let alive = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      apiRequest<{ incidents?: { state: string }[] }>("/api/system/observability", { token })
        .then((data) => {
          if (alive) setCount((data.incidents ?? []).filter((row) => row.state === "open").length);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [token, enabled]);
  return count;
}
