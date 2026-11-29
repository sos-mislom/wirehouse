import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import {
  saveSource,
  saveExternalLink,
  selectLinkAuthority,
  processExchange,
  publicExternalLink,
} from "../apps/api/src/domain/accounting.js";

const source = (f, name) =>
  saveSource(f.db, f.admin, null, { name, environment: "test", active: true });
const packet = (kind, items) => ({
  messageId: crypto.randomUUID(),
  kind,
  items,
  schemaVersion: 1,
  environment: "test",
});
const party = (f, externalId, name, version = 1) => ({
  externalId,
  name,
  version,
  inn: f.tenant.inn,
  contactName: "Анна Волкова",
  phone: "",
  email: "contact@sever.example",
});
const bind = (
  f,
  s,
  externalId,
  syncMode = "master",
  entityType = "tenants",
  localId = f.tenant.id,
) =>
  saveExternalLink(f.db, {
    sourceId: s.id,
    externalId,
    entityType,
    localId,
    version: 0,
    syncMode,
  });
const getLink = (f, s, kind = "tenants") =>
  f.db.data.external_links.find(
    (l) => l.sourceId === s.id && l.entityType === kind,
  );

test("Same INN from another source requires explicit matching and never enrolls or duplicates a party", () => {
  const f = fixture();
  try {
    const s = source(f, "Управление недвижимостью"),
      before = structuredClone(f.db.data.tenants),
      users = structuredClone(f.db.data.users);
    const conflict = processExchange(
      f.db,
      s.id,
      packet("tenants", [party(f, "rent-party", "Север Транс")]),
      "test",
    );
    assert.equal(conflict.status, "failed");
    assert.match(conflict.error, /сопоставление/);
    assert.deepEqual(f.db.data.tenants, before);
    assert.equal(getLink(f, s), undefined);
    bind(f, s, "rent-party", "reference");
    const result = processExchange(
      f.db,
      s.id,
      packet("tenants", [party(f, "rent-party", "Север Транс")]),
      "test",
    );
    assert.equal(result.status, "applied");
    assert.deepEqual(result.result, { created: 0, updated: 0, skipped: 1 });
    assert.deepEqual(f.db.data.tenants, before);
    assert.deepEqual(f.db.data.users, users);
    assert.equal(getLink(f, s).version, 1);
  } finally {
    f.cleanup();
  }
});

test("BP master and rental reference coexist; takeover applies the verified rental snapshot atomically", () => {
  const f = fixture();
  try {
    const bp = source(f, "Бухгалтерия"),
      rent = source(f, "Управление недвижимостью");
    bind(f, bp, "bp-party");
    processExchange(
      f.db,
      bp.id,
      packet("tenants", [party(f, "bp-party", "СеверТранс")]),
      "test",
    );
    bind(f, rent, "rent-party", "reference");
    const rentalPacket = packet("tenants", [
      party(f, "rent-party", "Север Транс"),
    ]);
    processExchange(f.db, rent.id, rentalPacket, "test");
    assert.equal(f.db.getById("tenants", f.tenant.id).name, "СеверТранс");
    assert.equal(
      processExchange(
        f.db,
        bp.id,
        packet("tenants", [party(f, "bp-party", "СеверТранс Логистика", 2)]),
        "test",
      ).status,
      "applied",
    );
    const before = structuredClone(getLink(f, rent));
    selectLinkAuthority(f.db, before.id, { updatedAt: before.updatedAt });
    assert.equal(f.db.getById("tenants", f.tenant.id).name, "Север Транс");
    assert.equal(getLink(f, bp).syncMode, "reference");
    assert.equal(getLink(f, rent).syncMode, "master");
    assert.equal(getLink(f, rent).version, 1);
    assert.equal(getLink(f, rent).payloadHash, before.payloadHash);
    assert.equal(
      f.db.data.tenants.filter((t) => t.inn === f.tenant.inn).length,
      1,
    );
    assert.equal(
      processExchange(f.db, rent.id, rentalPacket, "test").duplicate,
      true,
    );
    const old = getLink(f, bp);
    selectLinkAuthority(f.db, old.id, { updatedAt: old.updatedAt });
    assert.equal(
      f.db.getById("tenants", f.tenant.id).name,
      "СеверТранс Логистика",
    );
    assert.equal(getLink(f, rent).syncMode, "reference");
    assert.equal(
      f.db.data.external_links.filter((l) => l.syncMode === "master").length,
      1,
    );
  } finally {
    f.cleanup();
  }
});

test("Reference version/hash replays stay idempotent and an incorrect INN cannot replace the mapped party", () => {
  const f = fixture();
  try {
    const s = source(f, "Управление недвижимостью");
    bind(f, s, "rent-party", "reference");
    const body = party(f, "rent-party", "Север Транс");
    processExchange(f.db, s.id, packet("tenants", [body]), "test");
    const before = structuredClone(getLink(f, s));
    const same = processExchange(f.db, s.id, packet("tenants", [body]), "test");
    assert.equal(same.result.skipped, 1);
    const bad = processExchange(
      f.db,
      s.id,
      packet("tenants", [{ ...body, version: 2, inn: "7700000001" }]),
      "test",
    );
    assert.equal(bad.status, "failed");
    assert.deepEqual(getLink(f, s), before);
    const altered = processExchange(
      f.db,
      s.id,
      packet("tenants", [{ ...body, name: "Другая запись" }]),
      "test",
    );
    assert.equal(altered.status, "failed");
    assert.deepEqual(getLink(f, s), before);
  } finally {
    f.cleanup();
  }
});

test("A second writer is rejected until an explicit authority action; stale and corrupted actions make no partial change", () => {
  const f = fixture();
  try {
    const bp = source(f, "Бухгалтерия"),
      rent = source(f, "Управление недвижимостью");
    bind(f, bp, "bp");
    assert.throws(
      () => bind(f, rent, "rent"),
      (e) => e.code === "MASTER_SOURCE_CONFLICT",
    );
    bind(f, rent, "rent", "reference");
    processExchange(
      f.db,
      rent.id,
      packet("tenants", [party(f, "rent", "Север Транс")]),
      "test",
    );
    const row = getLink(f, rent),
      before = structuredClone(f.db.data.external_links);
    assert.throws(
      () =>
        selectLinkAuthority(f.db, row.id, {
          updatedAt: "2000-01-01T00:00:00.000Z",
        }),
      (e) => e.code === "VERSION_CONFLICT",
    );
    assert.deepEqual(f.db.data.external_links, before);
    getLink(f, rent).sourceSnapshot.name = "Поврежденный снимок";
    const changed = structuredClone(f.db.data.external_links);
    assert.throws(
      () => selectLinkAuthority(f.db, row.id, { updatedAt: row.updatedAt }),
      (e) => e.code === "VERSION_CONFLICT",
    );
    assert.deepEqual(f.db.data.external_links, changed);
    assert.equal(getLink(f, bp).syncMode, "master");
  } finally {
    f.cleanup();
  }
});

test("An explicitly matched unit must retain the same mapped parent; source snapshots are excluded from public links", () => {
  const f = fixture();
  try {
    const s = source(f, "Управление недвижимостью");
    bind(f, s, "parent", "reference", "properties", f.other.id);
    bind(f, s, "room", "reference", "units", f.unit.id);
    const body = {
      externalId: "room",
      version: 1,
      propertyExternalId: "parent",
      number: "101",
      floor: 1,
      area: 100,
      type: "office",
      building: "А",
      entrance: "1",
    };
    const before = structuredClone(f.db.data.units);
    assert.equal(
      processExchange(f.db, s.id, packet("units", [body]), "test").status,
      "failed",
    );
    assert.deepEqual(f.db.data.units, before);
    assert.equal(getLink(f, s, "units").version, 0);
    const publicLink = publicExternalLink({
      ...getLink(f, s, "units"),
      sourceSnapshot: { name: "Internal source fields" },
    });
    assert.equal(publicLink.snapshotAvailable, true);
    assert.equal(Object.hasOwn(publicLink, "sourceSnapshot"), false);
  } finally {
    f.cleanup();
  }
});

test("Legacy verified packets can supply a takeover snapshot without inventing a source version", () => {
  const f = fixture();
  try {
    const s = source(f, "Управление недвижимостью");
    bind(f, s, "rent", "reference");
    processExchange(
      f.db,
      s.id,
      packet("tenants", [party(f, "rent", "Север Транс")]),
      "test",
    );
    const row = getLink(f, s);
    delete row.sourceSnapshot;
    selectLinkAuthority(f.db, row.id, { updatedAt: row.updatedAt });
    assert.equal(f.db.getById("tenants", f.tenant.id).name, "Север Транс");
    assert.equal(getLink(f, s).version, 1);
  } finally {
    f.cleanup();
  }
});
