import { isMobileApp } from "../mobile-product";
import {queueableFieldCommand,fieldCommandVersionScope} from '../../../../packages/contracts/src/offline-commands';
import { getAccessToken, onSessionChange } from "../api/session";
import {
  isNativeRecordRuntime,
  recordIdentity,
  recordError,
} from "./secure-records";
import {
  addProtectedCommand,
  loadProtectedOutbox,
  removeProtectedCommand,
  updateProtectedCommand,
  resetProtectedOutboxMemory,
  outboxProtectionState,
  type ProtectedContext,
  type OutboxIo,
} from "./protected-outbox-store";
export { outboxProtectionState };

// Offline queue for a worker's commands in the mobile app. When the server
// cannot be reached, a supported command is saved on the phone and sent in
// order once the connection returns, with its original Idempotency-Key so a
// command that did reach the server is never applied twice. Only commands
// whose follow-up does not need the server's answer are queued; everything
// else still fails with a network error.

export type OutboxEntry = {
  seq?: number;
  owner: string;
  method: string;
  path: string;
  body: unknown;
  key: string;
  createdAt: number;
  status: "pending" | "failed";
  // Only false proves the body/key pair has never left this device. Missing
  // metadata in an older queue is treated as an uncertain previous attempt.
  dispatched?: boolean;
  error?: string;
  ticketNumber?: string;
};

export const QUEUED_MESSAGE =
  "Нет связи с сервером. Действие сохранено на телефоне и отправится автоматически, когда связь вернётся.";

const queueable: [string, RegExp][] = [
  ["POST", /^\/api\/tickets$/],
  ["POST", /^\/api\/readings\/submissions(?:\/with-photo)?$/],
  ["POST", /^\/api\/tickets\/[^/]+\/comments$/],
  ["POST", /^\/api\/tickets\/[^/]+\/attachments$/],
  ["PUT", /^\/api\/tickets\/[^/]+\/checklist\/[^/]+$/],
  ["POST", /^\/api\/tickets\/[^/]+\/workflow\/decision$/],
  ["POST", /^\/api\/documents$/],
];

export function isQueueable(method: string, path: string, body: unknown) {
  if (!isMobileApp || typeof indexedDB === "undefined") return false;
  if (!queueable.some(([m, pattern]) => m === method && pattern.test(path)) && !queueableFieldCommand(method,path,body))
    return false;
  // Only links to already existing, known business entities can be attached.
  // A caller needing the new document ID must wait for the real server reply.
  if (path === "/api/documents") {
    const links = (body as { links?: { entityType?: string; entityId?: string }[] })?.links;
    return (
      Array.isArray(links) &&
      links.length > 0 &&
      links.length <= 20 &&
      links.every((link) =>
        ["properties","buildings","units","equipment","leases","personal_accounts","tickets","meters","maintenance_plans"].includes(link.entityType??"") &&
        typeof link.entityId === "string" && Boolean(link.entityId))
    );
  }
  return true;
}

// The account the session token belongs to (JWT subject), so a queue survives
// a renewed session of the same person but is never sent as someone else.
export function tokenOwner(token: string) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const subject = JSON.parse(atob(payload)).sub;
    if (typeof subject === "string" && subject) return subject;
  } catch {
    // Fall through to an opaque owner.
  }
  return `token:${token.length}:${token.slice(-16)}`;
}

const databaseName = "wirehouse-outbox";
const storeName = "commands";
// Server receipts last 24 hours. Never replay an ambiguous command after its
// receipt could have expired; the worker must check the task before acting again.
const automaticReplayForMs = 23 * 60 * 60 * 1000;
let database: Promise<IDBDatabase> | undefined;
let entries: OutboxEntry[] = [];
let loaded: Promise<void> | undefined;
let generation = 0;
let nativeSession = "";
let mutation: Promise<void> = Promise.resolve();
function mutate<T>(operation: () => Promise<T>) {
  const pending = mutation.then(operation);
  mutation = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}
const listeners = new Set<() => void>();
const sentListeners = new Set<() => void>();
type SendResult = { item?: { updatedAt?: string; id?: string } } | undefined;
export type CommandDelivery = {entry:Readonly<OutboxEntry>;result:SendResult};
const deliveryListeners = new Set<(delivery:CommandDelivery)=>void>();
const emit = () => listeners.forEach((listener) => listener());

function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(
      databaseName,
      isNativeRecordRuntime() ? 2 : 1,
    );
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName))
        request.result.createObjectStore(storeName, {
          keyPath: "seq",
          autoIncrement: true,
        });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

function write<T>(use: (store: IDBObjectStore) => IDBRequest<T> | void) {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const transaction = db.transaction(storeName, "readwrite");
        const request = use(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request?.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      }),
  );
}

const protectedIo: OutboxIo = {
  all: () =>
    open().then(
      (db) =>
        new Promise<unknown[]>((resolve, reject) => {
          const request = db
            .transaction(storeName)
            .objectStore(storeName)
            .getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }),
    ),
  reserve: async (row) => Number(await write((store) => store.add(row))),
  replace: (seq, previous, next, current) =>
    compareStored(seq, previous, next, current),
  remove: (seq, previous, current) =>
    compareStored(seq, previous, undefined, current),
};
async function compareStored(
  seq: number,
  previous: unknown,
  next?: unknown,
  current = () => true,
) {
  await open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(storeName, "readwrite"),
          store = transaction.objectStore(storeName);
        let conflict = false;
        const request = store.get(seq);
        request.onsuccess = () => {
          if (
            !current() ||
            JSON.stringify(request.result) !== JSON.stringify(previous)
          ) {
            conflict = true;
            transaction.abort();
            return;
          }
          if (next === undefined) store.delete(seq);
          else store.put(next);
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () =>
          reject(
            conflict
              ? recordError("SECURE_QUEUE_CONCURRENT_CHANGE")
              : transaction.error,
          );
      }),
  );
}
function resetNativeSession(identity: string) {
  if (identity === nativeSession) return;
  generation++;
  nativeSession = identity;
  entries = [];
  loaded = undefined;
  resetProtectedOutboxMemory();
  emit();
}
function protectedContext(token = getAccessToken() ?? ""): ProtectedContext {
  const identity = recordIdentity(token),
    current = recordIdentity(getAccessToken() ?? "");
  if (
    identity.owner !== current.owner ||
    identity.sessionId !== current.sessionId
  )
    throw recordError("AUTH_OPERATION_SUPERSEDED");
  resetNativeSession(`${identity.owner}:${identity.sessionId}`);
  const started = generation;
  return {
    identity,
    current: () => {
      if (started !== generation) return false;
      try {
        const now = recordIdentity(getAccessToken() ?? "");
        return (
          now.owner === identity.owner && now.sessionId === identity.sessionId
        );
      } catch {
        return false;
      }
    },
  };
}
onSessionChange((change) => {
  if (!isNativeRecordRuntime()) return;
  if (!change) {
    resetNativeSession("");
    return;
  }
  try {
    const identity = recordIdentity(change.token);
    resetNativeSession(`${identity.owner}:${identity.sessionId}`);
  } catch {
    resetNativeSession("");
  }
});
async function persist(entry: OutboxEntry, add = false) {
  if (!isNativeRecordRuntime())
    return Number(
      await write((store) => (add ? store.add(entry) : store.put(entry))),
    );
  const context = protectedContext();
  if (entry.owner !== context.identity.owner)
    throw recordError("SECURE_OWNER_MISMATCH");
  if (add) return addProtectedCommand(protectedIo, entry, context);
  await updateProtectedCommand(protectedIo, entry, context);
  return entry.seq!;
}
async function removeStored(entry: OutboxEntry) {
  if (!isNativeRecordRuntime()) {
    await write((store) => store.delete(entry.seq!));
    return;
  }
  await removeProtectedCommand(protectedIo, entry, protectedContext());
}

function load(token?: string) {
  if (isNativeRecordRuntime()) {
    if (!token && !getAccessToken()) return Promise.resolve();
    const context = protectedContext(token);
    loaded ??= loadProtectedOutbox(protectedIo, context)
      .then((saved) => {
        if (!context.current()) throw recordError("AUTH_OPERATION_SUPERSEDED");
        entries = saved;
        emit();
      })
      .catch((error) => {
        loaded = undefined;
        throw error;
      });
    return loaded;
  }
  loaded ??= open()
    .then(
      (db) =>
        new Promise<OutboxEntry[]>((resolve, reject) => {
          const request = db
            .transaction(storeName)
            .objectStore(storeName)
            .getAll();
          request.onsuccess = () => resolve(request.result as OutboxEntry[]);
          request.onerror = () => reject(request.error);
        }),
    )
    .then((saved) => {
      entries = saved.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      emit();
    })
    .catch(() => undefined);
  return loaded;
}

export const outboxStatus = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    if (isMobileApp && typeof indexedDB !== "undefined")
      void load().catch(() => undefined);
    return () => {
      listeners.delete(listener);
    };
  },
  get: () => entries,
};

export function onOutboxSent(listener: () => void) {
  sentListeners.add(listener);
  return () => {
    sentListeners.delete(listener);
  };
}

/** A real server acknowledgement, never a speculative local creation. */
export function onCommandDelivered(listener:(delivery:CommandDelivery)=>void){
  deliveryListeners.add(listener);
  return()=>{deliveryListeners.delete(listener);};
}

export async function hasPendingCommands(token: string | undefined) {
  if (!token || !isMobileApp || typeof indexedDB === "undefined") return false;
  await load(token);
  const owner = tokenOwner(token);
  return entries.some((e) => e.owner === owner && e.status === "pending");
}

export async function enqueueCommand(
  command: Omit<OutboxEntry, "seq" | "owner" | "createdAt" | "status"> & {
    token: string;
  },
) {
  const snapshot = structuredClone(command.body);
  return mutate(async () => {
    await load(command.token);
    const owner = tokenOwner(command.token);
    const body = JSON.stringify(snapshot);
    // A repeated tap on the same action while offline is queued once.
    if (
      entries.some(
        (e) =>
          e.owner === owner &&
          e.status === "pending" &&
          e.method === command.method &&
          e.path === command.path &&
          JSON.stringify(e.body) === body,
      )
    )
      return;
    const entry: OutboxEntry = {
      owner,
      method: command.method,
      path: command.path,
      body: snapshot,
      key: command.key,
      dispatched: command.dispatched ?? false,
      createdAt: Date.now(),
      status: "pending",
    };
    const started = generation;
    entry.seq = await persist(entry, true);
    if (isNativeRecordRuntime() && started !== generation)
      throw recordError("AUTH_OPERATION_SUPERSEDED");
    entries = [...entries, entry];
    emit();
  });
}

export async function dismissCommand(seq: number) {
  return mutate(async () => {
    const entry = entries.find((entry) => entry.seq === seq);
    if (!entry) return;
    const started = generation;
    await removeStored(entry);
    if (isNativeRecordRuntime() && started !== generation) return;
    entries = entries.filter((e) => e.seq !== seq);
    emit();
  });
}

export async function discardCommands(token: string) {
  return mutate(async () => {
    await load(token);
    const owner = tokenOwner(token);
    const mine = entries.filter((e) => e.owner === owner);
    const started = generation;
    for (const entry of mine)
      if (entry.seq !== undefined) await removeStored(entry);
    if (isNativeRecordRuntime() && started !== generation) return;
    entries = entries.filter((e) => e.owner !== owner);
    emit();
  });
}

const nextPending = (owner: string, afterSeq: number) =>
  entries.find(
    (e) => e.owner === owner && e.status === "pending" && e.seq! > afterSeq,
  );

type Send = (
  entry: OutboxEntry,
  body: unknown,
) => Promise<SendResult>;

let flushing: Promise<void> | undefined;
let flushingIdentity = "";

// Sends the signed-in person's pending commands in order. Stops at the first
// command that cannot reach the server; a command the server rejects (task
// reassigned, already closed) is marked failed with the reason and skipped.
export function flushOutbox(token: string, send: Send): Promise<void> {
  if (!isMobileApp || typeof indexedDB === "undefined")
    return Promise.resolve();
  let identity = tokenOwner(token);
  if (isNativeRecordRuntime()) {
    try {
      const owner = recordIdentity(token);
      identity = `${owner.owner}:${owner.sessionId}`;
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (flushing && flushingIdentity !== identity) {
    return flushing.catch(() => undefined).then(() => flushOutbox(token, send));
  }
  if (!flushing) flushingIdentity = identity;
  flushing ??= (async () => {
    await load(token);
    const context = isNativeRecordRuntime() ? protectedContext(token) : null;
    const alive = () => !context || context.current();
    const owner = tokenOwner(token);
    // Edits queued together carry the version actually seen offline. Only our
    // own successful earlier edit of that same record may advance the version.
    const versions = new Map<string, { from: string; to: string }>();
    let sent = 0;
    // Offline, the order of taps may not satisfy the server's rules (work
    // started before the required "before" photo was taken). A rejected
    // command is retried once after the commands queued behind it went out.
    const rejected: {
      entry: OutboxEntry;
      error: unknown;
      sentBefore: number;
    }[] = [];
    const attempt = async (entry: OutboxEntry) => {
      if (!alive()) return "stop" as const;
      const versionScope = fieldCommandVersionScope(entry.method,entry.path);
      const queuedVersion = versionScope
        ? (entry.body as { updatedAt?: string } | null)?.updatedAt
        : undefined;
      const moved = versionScope ? versions.get(versionScope) : undefined;
      const body =
        entry.dispatched === false && moved && moved.from === queuedVersion
          ? { ...(entry.body as object), updatedAt: moved.to }
          : entry.body;
      if (body !== entry.body || entry.dispatched !== true) {
        // A lost response must retry the exact same body, including after the
        // app restarts. Persist the advanced version before sending its key.
        const persisted = await mutate(async () => {
          if (!alive()) return false;
          const current = entries.find(item => item.seq === entry.seq);
          if (!current || current.status !== "pending") return false;
          const saved = { ...current, body, dispatched: true };
          await persist(saved);
          if (!alive()) return false;
          Object.assign(entry, saved);
          entries = entries.map(item => item.seq === entry.seq ? saved : item);
          return true;
        });
        if (!persisted) return "stop" as const;
      }
      try {
        const result = await send(entry, body);
        if (!alive()) return "stop" as const;
        await dismissCommand(entry.seq!);
        if (!alive()) return "stop" as const;
        sent++;
        if (versionScope && queuedVersion && result?.item?.updatedAt)
          versions.set(versionScope, {
            from: queuedVersion,
            to: result.item.updatedAt,
          });
        for(const listener of deliveryListeners){
          try{listener({entry:{...entry},result});}
          catch{console.error('Queued action view could not be refreshed');}
        }
        return "sent" as const;
      } catch (error) {
        const { status = 0, code = "" } = error as {
          status?: number;
          code?: string;
        };
        // No answer, expired session or server trouble: try again later.
        if (
          !status ||
          code === "QUEUED_OFFLINE" ||
          status === 401 ||
          status === 408 ||
          status === 429 ||
          status >= 500
        )
          return "stop" as const;
        return error;
      }
    };
    const markFailed = async (entry: OutboxEntry, error: unknown) => {
      const failed: OutboxEntry = {
        ...entry,
        status: "failed",
        error: error instanceof Error ? error.message : "Ошибка отправки",
      };
      await mutate(async () => {
        if (!alive()) return;
        await persist(failed);
        if (!alive()) return;
        entries = entries.map((e) => (e.seq === entry.seq ? failed : e));
        emit();
      });
    };
    let lastSeq = -1;
    let stopped = false;
    // Re-read the list each time: commands queued during sending go last.
    for (
      let entry = nextPending(owner, lastSeq);
      entry && alive();
      entry = nextPending(owner, lastSeq)
    ) {
      lastSeq = entry.seq!;
      if (
        !Number.isFinite(entry.createdAt) ||
        Date.now() - entry.createdAt >= automaticReplayForMs
      ) {
        await markFailed(
          entry,
          new Error(
            "Срок автоматической отправки истёк. Проверьте задание перед повтором действия.",
          ),
        );
        continue;
      }
      const outcome = await attempt(entry);
      if (outcome === "stop") {
        stopped = true;
        break;
      }
      if (outcome !== "sent")
        rejected.push({ entry, error: outcome, sentBefore: sent });
    }
    for (const { entry, error, sentBefore } of rejected) {
      const retry =
        !stopped && sent > sentBefore ? await attempt(entry) : error;
      if (retry === "stop") break;
      if (retry !== "sent") await markFailed(entry, retry);
    }
    if (sent && alive()) sentListeners.forEach((listener) => listener());
  })().finally(() => {
    flushing = undefined;
    flushingIdentity = "";
  });
  return flushing;
}

// Keeps the task number for display once known: a task taken away from the
// worker disappears from their list, but its failed command must stay readable.
export function rememberTicketNumber(seq: number, ticketNumber: string) {
  const entry = entries.find((e) => e.seq === seq);
  if (!entry || entry.ticketNumber === ticketNumber) return;
  const started = generation;
  void mutate(async () => {
    if (isNativeRecordRuntime() && started !== generation) return;
    const current = entries.find((item) => item.seq === seq);
    if (!current) return;
    const updated = { ...current, ticketNumber };
    await persist(updated);
    if (isNativeRecordRuntime() && started !== generation) return;
    entries = entries.map((item) => (item.seq === seq ? updated : item));
  }).catch(() => undefined);
}
