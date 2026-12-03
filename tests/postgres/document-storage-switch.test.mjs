import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { createFixtureAccessToken } from "../session-fixtures.mjs";
import { saveOperation } from "../../apps/api/src/operations.js";
import { createFileStorage } from "../../apps/api/src/file-storage.js";
import { registerDocument } from "../../apps/api/src/domain/documents.js";

test("Document ID, hash, version and six entity links survive copying bytes from the local archive to S3", async (t) => {
  if (!process.env.TEST_POSTGRES_URL)
    return t.skip("TEST_POSTGRES_URL required");
  const f = fixture();
  t.after(f.cleanup);
  const equipment = saveOperation(f.db, f.manager, "equipment", null, {
    propertyId: f.property.id,
    unitId: f.unit.id,
    name: "Ворота",
    type: "gate",
    status: "active",
  });
  const plan = saveOperation(f.db, f.manager, "plans", null, {
    propertyId: f.property.id,
    unitId: f.unit.id,
    name: "Осмотр",
    nextDate: "2030-01-21",
    recurrence: "months",
    intervalCount: 1,
    checklist: ["Осмотреть"],
  });
  const ticket = f.db.createTicket({
    unitId: f.unit.id,
    createdBy: f.admin.id,
    assignedTo: f.worker.id,
    category: "maintenance",
    priority: "medium",
    title: "Осмотр ворот",
    description: "По графику",
  });
  const links = [
    ["properties", f.property],
    ["units", f.unit],
    ["leases", f.lease],
    ["equipment", equipment],
    ["tickets", ticket],
    ["maintenance_plans", plan],
  ].map(([entityType, record]) => ({
    entityType,
    entityId: record.id,
    phase: "general",
  }));
  const content = Buffer.from("Отключить питание до осмотра привода ворот.");
  const hash = crypto.createHash("sha256").update(content).digest("hex");
  const file = crypto.randomUUID() + ".txt";
  const config = {
    documentStoragePath: path.join(f.dir, "documents"),
    ticketAttachmentStoragePath: path.join(f.dir, "tickets"),
  };
  const local = createFileStorage(config);
  const localKey = local.keyFor("documents", file);
  await local.put({ key: localKey, content });
  const doc = registerDocument(
    f.db,
    f.manager,
    {
      name: "Инструкция по осмотру",
      category: "instruction",
      mimeType: "text/plain",
      links,
    },
    file,
    content.length,
    { sha256: hash },
  );

  // Exercise the real SDK/HTTP transport against a self-contained S3 protocol fixture.
  const objects = new Map();
  const endpoint = http
    .createServer(async (req, res) => {
      const key = new URL(req.url, "http://fixture.local").pathname;
      if (req.method === "PUT") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        objects.set(key, Buffer.concat(chunks));
        res.writeHead(200, { ETag: '"local-fixture"' });
        res.end();
      } else if (req.method === "GET" && objects.has(key)) {
        const data = objects.get(key);
        res.writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Length": data.length,
        });
        res.end(data);
      } else if (req.method === "HEAD") {
        res.writeHead(200);
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    })
    .listen(0, "127.0.0.1");
  await once(endpoint, "listening");
  t.after(
    () =>
      new Promise((resolve) => {
        endpoint.closeAllConnections();
        endpoint.close(resolve);
      }),
  );
  const s3Endpoint = "http://127.0.0.1:" + endpoint.address().port;
  const s3 = createFileStorage({
    ...config,
    fileStorageDriver: "s3",
    s3Endpoint,
    s3Bucket: "fixture",
    s3Region: "us-east-1",
    s3AccessKeyId: "fixture",
    s3SecretAccessKey: "fixture",
    s3ForcePathStyle: true,
  });
  await s3.put({
    key: s3.keyFor("documents", file),
    content: await local.get({ key: localKey }),
    contentType: "text/plain",
  });
  await local.delete({ key: localKey });
  assert.equal(await local.exists({ key: localKey }), false);
  const { base, call, secret } = await startBusinessHttp(t, f, {
    env: {
      FILE_STORAGE_DRIVER: "s3",
      S3_ENDPOINT: s3Endpoint,
      S3_BUCKET: "fixture",
      S3_REGION: "us-east-1",
      S3_ACCESS_KEY_ID: "fixture",
      S3_SECRET_ACCESS_KEY: "fixture",
    },
  });
  for (const { entityType, entityId } of links) {
    const registry = await call(
      "/api/documents?entityType=" + entityType + "&entityId=" + entityId,
      f.manager,
    );
    assert.equal(registry.status, 200);
    const [item] = registry.body.items;
    assert.equal(item.id, doc.id);
    assert.equal(item.version, 1);
    assert.equal(item.sha256, hash);
    assert.equal(item.links.length, 6);
  }
  const token = createFixtureAccessToken(
    { sub: f.manager.id, role: f.manager.role },
    secret,
  );
  const result = await fetch(base + "/api/documents/" + doc.id + "/file", {
    headers: { Authorization: "Bearer " + token },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), content);
});
