import {
  opaqueRecordKey,
  recordError,
  sealRecord,
  unsealRecord,
  type RecordIdentity,
} from "./secure-records";
import type { OutboxEntry } from "./outbox";

type ProtectedRow = {
  seq: number;
  secure: 1;
  ownerHash: string;
  nonce: string;
  sealed: string;
};
export type OutboxIo = {
  all(): Promise<unknown[]>;
  reserve(row: Omit<ProtectedRow, "seq">): Promise<number>;
  replace(
    seq: number,
    previous: unknown,
    next: ProtectedRow,
    current?: () => boolean,
  ): Promise<void>;
  remove(
    seq: number,
    previous: unknown,
    current?: () => boolean,
  ): Promise<void>;
};
export type ProtectedContext = { identity: RecordIdentity; current(): boolean };
const metadata = new Map<number, ProtectedRow>();
let protectedOwner = "";
let legacyForeign = 0;
export const outboxProtectionState = () => ({
  encryptedRecords: metadata.size,
  legacyForeign,
  storageVersion: 2,
});
export function resetProtectedOutboxMemory() {
  metadata.clear();
  protectedOwner = "";
  legacyForeign = 0;
}
function active(context: ProtectedContext) {
  if (!context.current()) throw recordError("AUTH_OPERATION_SUPERSEDED");
  if (protectedOwner && protectedOwner !== context.identity.owner)
    throw recordError("SECURE_OWNER_MISMATCH");
  protectedOwner = context.identity.owner;
}
const encoded = (row: unknown): row is ProtectedRow =>
  Boolean(
    row &&
    typeof row === "object" &&
    (row as ProtectedRow).secure === 1 &&
    typeof (row as ProtectedRow).ownerHash === "string" &&
    /^[a-f0-9]{64}$/.test((row as ProtectedRow).ownerHash) &&
    typeof (row as ProtectedRow).nonce === "string" &&
    /^[0-9a-f-]{36}$/i.test((row as ProtectedRow).nonce) &&
    typeof (row as ProtectedRow).sealed === "string" &&
    Number.isInteger((row as ProtectedRow).seq) &&
    (row as ProtectedRow).seq > 0,
  );
function validEntry(entry: OutboxEntry, owner: string, seq: number) {
  return (
    entry &&
    entry.owner === owner &&
    entry.seq === seq &&
    typeof entry.path === "string" &&
    typeof entry.method === "string" &&
    typeof entry.key === "string" &&
    Boolean(entry.key) &&
    Number.isFinite(entry.createdAt) &&
    ["pending", "failed"].includes(entry.status)
  );
}
async function encrypt(
  entry: OutboxEntry,
  row: ProtectedRow,
  context: ProtectedContext,
) {
  active(context);
  const sealed = await sealRecord(
    {
      scope: "outbox",
      owner: context.identity.owner,
      key: `${row.seq}:${row.nonce}`,
    },
    JSON.stringify(entry),
  );
  active(context);
  return { ...row, sealed };
}

export async function loadProtectedOutbox(
  io: OutboxIo,
  context: ProtectedContext,
) {
  active(context);
  const ownerHash = await opaqueRecordKey(
    `outbox-owner:${context.identity.owner}`,
  );
  const rows = await io.all();
  active(context);
  const opened: OutboxEntry[] = [];
  legacyForeign = 0;
  for (const raw of rows) {
    active(context);
    if (!encoded(raw)) {
      if (
        raw &&
        typeof raw === "object" &&
        (raw as ProtectedRow).secure === 1
      ) {
        if ((raw as ProtectedRow).ownerHash === ownerHash)
          throw recordError("SECURE_RECORD_CORRUPT");
        continue;
      }
      const legacy = raw as OutboxEntry;
      if (!legacy || legacy.owner !== context.identity.owner) {
        legacyForeign++;
        continue;
      }
      if (
        !Number.isInteger(legacy.seq) ||
        !validEntry(legacy, context.identity.owner, legacy.seq!)
      )
        throw recordError("SECURE_LEGACY_QUEUE_INVALID");
      const row: ProtectedRow = {
        seq: legacy.seq!,
        secure: 1,
        ownerHash,
        nonce: crypto.randomUUID(),
        sealed: "",
      };
      // Replace only after authenticated encryption succeeds. Failure retains
      // the original unsent command and never makes it a plaintext fallback.
      const protectedRow = await encrypt(legacy, row, context);
      active(context);
      await io.replace(row.seq, raw, protectedRow, context.current);
      active(context);
      metadata.set(row.seq, protectedRow);
      opened.push(structuredClone(legacy));
      continue;
    }
    if (raw.ownerHash !== ownerHash) continue;
    if (raw.sealed === "") {
      await io.remove(raw.seq, raw, context.current);
      continue;
    }
    const data = await unsealRecord(
      {
        scope: "outbox",
        owner: context.identity.owner,
        key: `${raw.seq}:${raw.nonce}`,
      },
      raw.sealed,
    );
    active(context);
    const entry = JSON.parse(data) as OutboxEntry;
    if (!validEntry(entry, context.identity.owner, raw.seq))
      throw recordError("SECURE_RECORD_CORRUPT");
    metadata.set(raw.seq, raw);
    opened.push(entry);
  }
  return opened.sort((a, b) => a.seq! - b.seq!);
}

export async function addProtectedCommand(
  io: OutboxIo,
  entry: OutboxEntry,
  context: ProtectedContext,
) {
  active(context);
  const ownerHash = await opaqueRecordKey(
    `outbox-owner:${context.identity.owner}`,
  );
  active(context);
  const initial = {
    secure: 1 as const,
    ownerHash,
    nonce: crypto.randomUUID(),
    sealed: "",
  };
  const seq = await io.reserve(initial);
  const reserved: ProtectedRow = { ...initial, seq };
  try {
    const protectedRow = await encrypt({ ...entry, seq }, reserved, context);
    active(context);
    await io.replace(seq, reserved, protectedRow, context.current);
    active(context);
    metadata.set(seq, protectedRow);
    return seq;
  } catch (error) {
    // The placeholder contains no command body and was never acknowledged.
    await io.remove(seq, reserved).catch(() => undefined);
    throw error;
  }
}
export async function updateProtectedCommand(
  io: OutboxIo,
  entry: OutboxEntry,
  context: ProtectedContext,
) {
  active(context);
  const previous =
    entry.seq === undefined ? undefined : metadata.get(entry.seq);
  if (!previous || entry.owner !== context.identity.owner)
    throw recordError("SECURE_OWNER_MISMATCH");
  const next = await encrypt(entry, previous, context);
  active(context);
  await io.replace(previous.seq, previous, next, context.current);
  active(context);
  metadata.set(previous.seq, next);
}
export async function removeProtectedCommand(
  io: OutboxIo,
  entry: OutboxEntry,
  context: ProtectedContext,
) {
  active(context);
  const previous =
    entry.seq === undefined ? undefined : metadata.get(entry.seq);
  if (!previous || entry.owner !== context.identity.owner)
    throw recordError("SECURE_OWNER_MISMATCH");
  await io.remove(previous.seq, previous, context.current);
  active(context);
  metadata.delete(previous.seq);
}
