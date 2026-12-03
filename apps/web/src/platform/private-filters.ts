import { useEffect, useRef, useState } from "react";
import { getAccessToken } from "../api/session";
import { isNativeRecordRuntime } from "./secure-records";
import { readSavedResponse, saveResponse } from "./offline-cache";

type Area = "localStorage" | "sessionStorage";
type Fields = Record<string, unknown>;
const prefixes = [
  "wirehouse.ticket-filters:",
  "wirehouse.dashboard.filters.v1:",
];
const publicStatuses = new Set([
  "all",
  "new",
  "in_progress",
  "on_hold",
  "waiting",
  "deferred",
  "completed",
  "closed",
  "resolved",
  "rejected",
  "unassigned",
]);
const publicPriorities = new Set(["low", "medium", "high", "critical"]);

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};
}
function harmless(value: Fields) {
  const clean: Fields = {};
  for (const key of ["archive", "overdue", "unassigned"])
    if (typeof value[key] === "boolean") clean[key] = value[key];
  if (typeof value.status === "string" && publicStatuses.has(value.status))
    clean.status = value.status;
  if (
    typeof value.priority === "string" &&
    publicPriorities.has(value.priority)
  )
    clean.priority = value.priority;
  if (value.deadline === "all" || value.deadline === "overdue")
    clean.deadline = value.deadline;
  return clean;
}

// Includes old accounts which may never sign in again after the update.
export function scrubLegacyNativeFilters() {
  if (!isNativeRecordRuntime()) return;
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const area = window[name];
      for (const key of Object.keys(area)) {
        if (!prefixes.some((prefix) => key.startsWith(prefix))) continue;
        const old = area.getItem(key);
        if (!old) continue;
        let clean = "{}";
        try {
          clean = JSON.stringify(harmless(fields(JSON.parse(old))));
        } catch {}
        if (old === clean) continue;
        area.removeItem(key); // Remove first: a failed write cannot retain the legacy query.
        if (clean !== "{}") area.setItem(key, clean);
      }
    } catch {
      /* Storage can be unavailable in managed clients. */
    }
  }
}

const pending = new Map<string, Promise<void>>();
function saveProtected(path: string, token: string, value: unknown) {
  const prior = pending.get(path) ?? Promise.resolve();
  const next = prior
    .then(() => saveResponse(path, token, value))
    .then(
      () => undefined,
      () => undefined,
    );
  pending.set(path, next);
  void next.finally(() => {
    if (pending.get(path) === next) pending.delete(path);
  });
}

export function usePrivateFilters<T extends Fields>(
  key: string,
  area: Area,
  decode: (data: Fields) => T,
) {
  const native = isNativeRecordRuntime();
  const path = "/preferences/" + key;
  function readPublic() {
    try {
      const data = fields(JSON.parse(window[area].getItem(key) ?? "{}"));
      return decode(native ? harmless(data) : data);
    } catch {
      return decode({});
    }
  }
  const [stored, set] = useState(() => ({ key, value: readPublic() }));
  const revision = useRef(0);
  useEffect(() => {
    if (!native) return;
    let active = true;
    const generation = revision.current;
    const token = getAccessToken();
    if (token) {
      void (async () => {
        await pending.get(path);
        const saved = await readSavedResponse(path, token);
        if (active && saved && revision.current === generation)
          set({ key, value: decode(fields(saved.payload)) });
      })();
    }
    return () => {
      active = false;
    };
  }, [key, native, path, decode]);
  function update(value: T) {
    ++revision.current;
    set({ key, value });
    try {
      window[area].setItem(
        key,
        JSON.stringify(native ? harmless(value) : value),
      );
    } catch {}
    const token = native && getAccessToken();
    if (token) saveProtected(path, token, value);
  }
  return [stored.key === key ? stored.value : readPublic(), update] as const;
}
