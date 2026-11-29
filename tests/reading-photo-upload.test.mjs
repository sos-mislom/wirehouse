import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { submitReadingWithPhoto } from "../apps/api/src/services/reading-photo-upload.js";
import { readingWithPhotoInput } from "../packages/contracts/src/business-workflows.ts";
import { readingFixture } from "./reading-photo-fixture.mjs";

test("Reading and photo preflight monthly/current ACL before any file write; errors restore all metadata", async (t) => {
  const f = readingFixture();
  t.after(f.cleanup);
  const stored = new Map(),
    writes = [];
  const fileStorage = {
    keyFor: (kind, name) => kind + "/" + name,
    put: async (file) => {
      writes.push(file.key);
      stored.set(file.key, file.content);
    },
    delete: async ({ key }) => stored.delete(key),
  };
  const send = (actor = f.actor, body = f.body, extra = {}) =>
    submitReadingWithPhoto({
      db: f.db,
      actor,
      body,
      fileStorage,
      sanitizeFilename: (n) => n,
      ...extra,
    });
  const before = structuredClone(f.db.data);
  const outsider = f.db.createUser({
    fullName: "Другой исполнитель",
    email: "other@example.invalid",
    password: "test-password-123",
    role: "worker",
    propertyId: f.other.id,
  });
  await assert.rejects(send(outsider), (e) => e.status === 403);
  assert.equal(writes.length, 0);
  assert.equal(f.db.data.entity_documents.length, 0);
  await assert.rejects(
    send(f.actor, { ...f.body, value: 99 }),
    /меньше предыдущего/,
  );
  assert.equal(writes.length, 0);
  await assert.rejects(
    send(f.actor, f.body, {
      fileStorage: {
        ...fileStorage,
        put: async () => {
          throw Error("scanner refused");
        },
      },
    }),
    /scanner refused/,
  );
  assert.equal(f.db.data.reading_submissions.length, 0);
  assert.equal(f.db.data.document_links.length, before.document_links.length);
  assert.equal(f.db.data.entity_documents.length, 0);
  await assert.rejects(
    send(f.actor, f.body, {
      notifyReadingEvent: async () => {
        throw Error("notification refused");
      },
    }),
    /notification refused/,
  );
  assert.equal(stored.size, 0);
  assert.equal(f.db.data.reading_submissions.length, 0);
  assert.equal(f.db.data.entity_documents.length, 0);
  const item = await send();
  assert.equal(item.status, "pending");
  assert.equal(item.previous, 100);
  const doc = f.db.getById("entity_documents", item.photoDocumentId);
  assert.equal(
    doc.sha256,
    crypto.createHash("sha256").update(f.content).digest("hex"),
  );
  assert.equal(doc.captureLocalTime, f.body.photo.captureLocalTime);
  assert.equal(doc.uploadedBy, f.actor.id);
  assert.equal(stored.size, 1);
  const count = writes.length;
  await assert.rejects(send(), /уже отправлено/);
  assert.equal(writes.length, count);
  assert.equal(stored.size, 1);
  assert.equal(f.db.data.entity_documents.length, 1);
});
test("Inline reading DTO rejects spoofed document identity, links and category", () => {
  const f = readingFixture();
  try {
    assert.equal(readingWithPhotoInput.safeParse(f.body).success, true);
    for (const extra of [
      { photoDocumentId: crypto.randomUUID() },
      {
        photo: {
          ...f.body.photo,
          links: [{ entityType: "meters", entityId: crypto.randomUUID() }],
        },
      },
      { photo: { ...f.body.photo, category: "other" } },
      { photo: { ...f.body.photo, sha256: "a".repeat(64) } },
    ])
      assert.equal(
        readingWithPhotoInput.safeParse({ ...f.body, ...extra }).success,
        false,
      );
  } finally {
    f.cleanup();
  }
});
