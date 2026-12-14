import { useEffect, useSyncExternalStore } from "react";
import { READ_OFFLINE_MESSAGE } from "../../api/read-errors";
import { serverConnection } from "../../platform/server-connection";

/**
 * A page-level «could not load: no connection» error is stale once the
 * server answers again (the screens reload themselves), so it is cleared.
 */
export function useOfflineReadErrorReset(
  error: string,
  setError: (message: string) => void,
) {
  const connection = useSyncExternalStore(
    serverConnection.subscribe,
    serverConnection.get,
  );
  useEffect(() => {
    if (connection === "online" && error.includes(READ_OFFLINE_MESSAGE))
      setError("");
  }, [connection, error, setError]);
}
