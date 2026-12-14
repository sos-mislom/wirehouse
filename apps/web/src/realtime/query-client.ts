import {
  resourcesForPath,
  type RealtimeResource,
  type RealtimeCursor,
} from "../../../../packages/contracts/src/realtime.ts";
import {
  isRequestCancelled,
  RequestCancelledError,
} from "../api/read-errors.ts";

export type QuerySnapshot<T> = { data?: T; error: string; loading: boolean };
type Entry = {
  token: string;
  path: string;
  snapshot: QuerySnapshot<unknown>;
  errorStatus?: number;
  stale: boolean;
  reuseUntil: number;
  listeners: Set<() => void>;
  pending?: Promise<unknown>;
  abort?: AbortController;
  generation: number;
  revision?: string;
  requestedAt?: number;
  startupRevision?: string;
  attempts: number;
  retry?: ReturnType<typeof setTimeout>;
  touched: number;
};
type Read = <T>(token: string, path: string, signal: AbortSignal, onRevision: (revision: string) => void) => Promise<T>;

// Shared by several screens and covered by the server's resource invalidations.
const sharedRegisters = new Set([
  "/api/structure",
  "/api/accounting",
  "/api/dispatch",
  "/api/ticket-types",
]);
const remountWindowMs = 15_000;

export class QueryClient {
  private entries = new Map<string, Entry>();
  private queued = new Set<Entry>();
  private timer?: ReturnType<typeof setTimeout>;
  onUnauthorized?: () => void;
  canReuseOnRemount?: (token: string) => boolean;
  private read: Read;
  private batchMs: number;
  constructor(read: Read, batchMs = 200) {
    this.read = read;
    this.batchMs = batchMs;
  }
  private entry(token: string, path: string) {
    const key = JSON.stringify([token, path]);
    let e = this.entries.get(key);
    if (!e) {
      e = {
        token,
        path,
        snapshot: { error: "", loading: true },
        stale: true,
        reuseUntil: 0,
        listeners: new Set(),
        generation: 0,
        attempts: 0,
        touched: Date.now(),
      };
      this.entries.set(key, e);
      if (this.entries.size > 150) {
        for (const [key, entry] of [...this.entries].sort(
          (a, b) => a[1].touched - b[1].touched,
        )) {
          if (this.entries.size <= 100) break;
          if (entry !== e && !entry.listeners.size && !entry.pending) {
            clearTimeout(entry.retry);
            this.entries.delete(key);
          }
        }
      }
    }
    e.touched = Date.now();
    return e;
  }
  snapshot<T>(token: string, path: string) {
    return this.entry(token, path).snapshot as QuerySnapshot<T>;
  }
  errorStatus(token: string, path: string) {
    return this.entries.get(JSON.stringify([token,path]))?.errorStatus;
  }
  private publish(e: Entry, snapshot: QuerySnapshot<unknown>) {
    e.snapshot = snapshot;
    for (const listener of e.listeners) listener();
  }
  subscribe(token: string, path: string, listener: () => void, delay = 0) {
    const e = this.entry(token, path);
    // An imperative read can also have populated this entry while the screen was closed.
    if (!e.listeners.size && e.reuseUntil) e.stale = true;
    e.listeners.add(listener);
    const timer = setTimeout(() => {
      if (!e.listeners.has(listener) || !e.stale) return;
      if (Date.now() < e.reuseUntil && this.canReuseOnRemount?.(token)) {
        e.stale = false;
        return;
      }
      void this.fetch(e).catch(() => {});
    }, delay);
    return () => {
      clearTimeout(timer);
      e.listeners.delete(listener);
      if (!e.listeners.size) {
        clearTimeout(e.retry);
        e.retry = undefined;
        // Inactive queries must not retry or race a changed search filter.
        e.stale = true;
        e.abort?.abort();
      }
    };
  }
  request<T>(token: string, path: string, force = false): Promise<T> {
    const e = this.entry(token, path);
    if (force) e.stale = true;
    if (!e.stale && e.snapshot.data !== undefined)
      return Promise.resolve(e.snapshot.data as T);
    return this.fetch(e) as Promise<T>;
  }
  private fetch(e: Entry): Promise<unknown> {
    if (e.pending) return e.pending;
    e.reuseUntil = 0;
    clearTimeout(e.retry);
    e.retry = undefined;
    this.queued.delete(e);
    const generation = e.generation;
    e.requestedAt = Date.now();
    e.revision = undefined;
    e.startupRevision = undefined;
    const abort = new AbortController();
    let revision: string | undefined;
    let cancelled = false;
    e.abort = abort;
    e.stale = false;
    this.publish(e, { ...e.snapshot, loading: true });
    const pending = Promise.resolve()
      .then(() => this.read(e.token, e.path, abort.signal, value => { revision = value; }))
      .then((data) => {
        if (abort.signal.aborted) throw new RequestCancelledError();
        e.revision = revision;
        if (e.startupRevision && e.startupRevision !== revision) e.generation++;
        e.attempts = 0;
        e.errorStatus = undefined;
        if (generation === e.generation && sharedRegisters.has(e.path.split("?")[0])) {
          // Assignment and lease access dates are evaluated in UTC by the API.
          const now = Date.now();
          const midnight = new Date(now).setUTCHours(24, 0, 0, 0);
          e.reuseUntil = Math.min(now + remountWindowMs, midnight);
        }
        this.publish(e, { data, error: "", loading: false });
        return data;
      })
      .catch((error: unknown) => {
        e.stale = true;
        const status = (error as { status?: number }).status ?? 0;
        const accessFailure = [401, 403, 404].includes(status);
        if (
          !accessFailure &&
          (isRequestCancelled(error, abort.signal) ||
            generation !== e.generation)
        ) {
          cancelled = true;
          this.publish(e, { ...e.snapshot, loading: false });
          throw new RequestCancelledError(error);
        }
        const retryable =
          !status || status >= 500 || status === 408 || status === 429;
        e.errorStatus = status;
        this.publish(e, {
          data:
            status === 401 || status === 403 || status === 404
              ? undefined
              : e.snapshot.data,
          error: `${error instanceof Error ? error.message : "Не удалось загрузить данные"}${retryable ? " Повторяем автоматически…" : ""}`,
          loading: false,
        });
        if (status === 401) this.onUnauthorized?.();
        if (retryable && e.listeners.size) {
          const delay =
            Math.min(30000, 1000 * 2 ** Math.min(e.attempts++, 5)) *
            (0.8 + Math.random() * 0.4);
          e.retry = setTimeout(() => {
            e.retry = undefined;
            void this.fetch(e).catch(() => {});
          }, delay);
        }
        throw error;
      })
      .finally(() => {
        if (e.pending !== pending) return;
        e.pending = undefined;
        e.abort = undefined;
        // Changes committed during an HTTP read require exactly one follow-up.
        if (
          (generation !== e.generation || cancelled || abort.signal.aborted) &&
          e.listeners.size
        ) {
          e.stale = true;
          this.queued.add(e);
          this.schedule();
        }
      });
    e.pending = pending;
    return pending;
  }
  invalidate(token: string, resources?: readonly RealtimeResource[], startup?: RealtimeCursor) {
    const now = Date.now();
    const earliest = Math.max(now - 15_000, new Date(now).setUTCHours(0, 0, 0, 0));
    for (const e of this.entries.values()) {
      if (
        e.token !== token ||
        (resources &&
          !resourcesForPath(e.path).some((r) => resources.includes(r)))
      )
        continue;
      // Only a fresh, session-local response from the exact handshake snapshot
      // can replace the initial resync. Unversioned/offline data is revalidated.
      if (startup && !e.stale && e.requestedAt && e.requestedAt >= earliest && e.requestedAt <= now) {
        const revision = `${startup.epoch}:${startup.revision}`;
        if (e.revision === revision) continue;
        if (e.pending && !e.revision) {
          e.startupRevision = revision;
          continue;
        }
      }
      e.stale = true;
      e.reuseUntil = 0;
      e.generation++;
      if (e.listeners.size) this.queued.add(e);
    }
    this.schedule();
  }
  private schedule() {
    // Fixed window, not a trailing debounce: continuous events cannot starve reads.
    if (this.timer || !this.queued.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const entries = [...this.queued];
      this.queued.clear();
      for (const e of entries)
        if (e.stale && e.listeners.size && !e.pending)
          void this.fetch(e).catch(() => {});
    }, this.batchMs);
  }
  clearExcept(token: string | null) {
    for (const [key, e] of this.entries)
      if (e.token !== token) {
        e.listeners.clear();
        e.abort?.abort();
        clearTimeout(e.retry);
        this.queued.delete(e);
        this.entries.delete(key);
      }
  }
  dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.queued.clear();
    this.clearExcept(null);
  }
}
