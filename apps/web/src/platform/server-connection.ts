import { sessionIdentity } from "./session-identity.ts";

export type ServerConnectionState = "connecting" | "online" | "offline";
export function createServerConnection(now = Date.now) {
  let owner = "",
    epoch = 0,
    status: ServerConnectionState = "connecting",
    httpAt = 0;
  const listeners = new Set<() => void>();
  const update = (next: ServerConnectionState) => {
    if (next === status) return;
    status = next;
    listeners.forEach((listener) => listener());
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => status,
    identity: () => owner,
    bind(token: string) {
      const identity = sessionIdentity(token),
        generation = ++epoch;
      if (owner !== identity) {
        owner = identity;
        httpAt = 0;
        update("connecting");
      }
      const active = () => generation === epoch && owner === identity;
      return {
        ready() {
          if (active()) update("online");
        },
        connecting() {
          if (active() && status !== "offline") update("connecting");
        },
        closed() {
          if (active() && status !== "offline" && now() - httpAt > 15000)
            update("connecting");
        },
        stop() {
          if (active()) epoch++;
        },
      };
    },
    http(token: string | undefined, reachable: boolean) {
      if (!token || !owner || sessionIdentity(token) !== owner) return;
      if (reachable) httpAt = now();
      update(reachable ? "online" : "offline");
    },
  };
}
export const serverConnection = createServerConnection();
