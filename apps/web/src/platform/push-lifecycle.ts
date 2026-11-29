import type { NotificationItem } from "../shared/types";
import { sessionIdentity as sessionOwner } from "./session-identity.ts";

export type NativeNotificationTarget = {
  entityType: "ticket" | "reading_submission" | "account_statement" | "document" | 'announcement';
  entityId: string;
  type?: string;
  // Supplied only by the authenticated inbox resolver, never by push data.
  inboxItem?: NotificationItem;
};

const identifier =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseNativeNotificationTarget(
  data: unknown,
): NativeNotificationTarget | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  const value = data as Record<string, unknown>;
  if (
    (value.entityType !== "ticket" &&
      value.entityType !== "reading_submission" && value.entityType !== "account_statement" && value.entityType !== "document" && value.entityType !== 'announcement') ||
    typeof value.entityId !== "string" ||
    !identifier.test(value.entityId)
  )
    return;
  return {
    entityType: value.entityType,
    entityId: value.entityId,
    ...(typeof value.type === "string" && /^[a-z_]{1,60}$/.test(value.type)
      ? { type: value.type }
      : {}),
  };
}

type PushSession = {
  token: string;
  open: (target: NativeNotificationTarget) => void;
  received: () => void;
};
// Refresh rotates the credential, not the authenticated recipient or session.

/** Native tap references wait for authentication and the current recipient ACL. */
export function createPushLifecycle(
  canOpen: (
    token: string,
    target: NativeNotificationTarget,
  ) => Promise<boolean | NativeNotificationTarget>,
) {
  let session: PushSession | undefined;
  let lastOwner: string | undefined;
  let generation = 0;
  let checking = false;
  let pending:
    | { key: string; target: NativeNotificationTarget; owner?: string }
    | undefined;
  const consumed = new Set<string>();
  const remember = (key: string) => {
    consumed.add(key);
    if (consumed.size > 64) consumed.delete(consumed.values().next().value!);
  };
  async function resume() {
    if (checking || !session || !pending) return;
    const active = session;
    const started = generation;
    const candidate = pending;
    if (candidate.owner && candidate.owner !== sessionOwner(active.token)) {
      pending = undefined;
      return;
    }
    candidate.owner = sessionOwner(active.token);
    checking = true;
    try {
      const allowed = await canOpen(active.token, candidate.target);
      if (session !== active || started !== generation || pending !== candidate)
        return;
      pending = undefined;
      remember(candidate.key);
      if (allowed)
        active.open(typeof allowed === "object" ? allowed : candidate.target);
    } catch {
      // Keep the reference while offline; retry on resume/online, never in a loop.
    } finally {
      checking = false;
      if (
        session &&
        pending &&
        (pending !== candidate || generation !== started)
      )
        void resume();
    }
  }
  return {
    bind(next: PushSession | undefined) {
      generation++;
      session = next;
      if (next) {
        if (lastOwner && lastOwner !== sessionOwner(next.token)) {
          pending = undefined;
          consumed.clear();
        }
        lastOwner = sessionOwner(next.token);
        void resume();
      } else if (pending?.owner) pending = undefined;
      const binding = next;
      return () => {
        if (session !== binding) return;
        session = undefined;
        generation++;
        // StrictMode may immediately bind the same account again. Its pending
        // tap is retained, but another account can never consume it.
      };
    },
    tap(id: unknown, data: unknown) {
      const target = parseNativeNotificationTarget(data);
      if (!target) return;
      const key =
        typeof id === "string" && id.length > 0 && id.length <= 300
          ? id
          : `${target.type ?? ""}:${target.entityType}:${target.entityId}`;
      if (consumed.has(key) || pending?.key === key) return;
      pending = { key, target, owner: session ? sessionOwner(session.token) : lastOwner };
      void resume();
    },
    received() {
      session?.received();
    },
    resume,
    isCurrent(token: string) {
      return session?.token === token;
    },
    clear() {
      session = undefined;
      generation++;
      pending = undefined;
      consumed.clear();
    },
  };
}
