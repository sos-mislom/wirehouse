import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readCollectionsFor } from "../apps/api/src/persistence/read-profiles.js";
import { emptyData } from "../apps/api/src/persistence/schema.js";
import { WarehouseDatabase } from "../apps/api/src/database.js";
import { createAccountingRoutes } from "../apps/api/src/routes/accounting.js";
import { createAuthSessionsService } from "../apps/api/src/services/auth-sessions.js";

const sourceId = "10000000-0000-4000-8000-000000000001";
const otherId = "10000000-0000-4000-8000-000000000002";
const pathname = `/api/integrations/accounting/${sourceId}/capabilities`;
const token = "synthetic-source-token";
const tokenHash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const source = {
  id: sourceId, active: true, environment: "production", tokenHash: tokenHash(token),
};

function model({ focused = true, sources = [source], reports = [] } = {}) {
  const data = {
    ...(focused ? {} : emptyData()), users: [],
    accounting_sources: structuredClone(sources), integration_reports: structuredClone(reports),
  };
  const seen = new Set();
  const db = new WarehouseDatabase();
  db.data = new Proxy(data, {
      get(target, key) {
        if (typeof key === "string") {
          assert.ok(Object.hasOwn(target, key), `Undeclared collection: ${key}`);
          seen.add(key);
        }
        return target[key];
      },
    });
  return { db, data, seen };
}

async function capabilities(f, { id = sourceId, key = token, method = "GET", environment = "production" } = {}) {
  const route = createAccountingRoutes({
    db: f.db, exchangeEnvironment: environment,
    requireAuth() { assert.fail("Machine capabilities must authenticate their source"); },
    ok(response, body) { Object.assign(response, { status: 200, body }); },
    json(response, status, body) { Object.assign(response, { status, body }); },
  });
  const url = new URL(`http://localhost/api/integrations/accounting/${id}/capabilities`);
  const request = { method, headers: key ? { authorization: `Bearer ${key}` } : {} };
  const response = {};
  assert.equal(await route(request, response, url), true);
  return response;
}

test("Only the exact machine capabilities path gets the three-table read profile", () => {
  assert.deepEqual(readCollectionsFor(pathname), ["users", "accounting_sources", "integration_reports"]);
  const workspace = readCollectionsFor("/api/integrations/accounting");
  for (const path of [
    pathname + "/", pathname + "/extra", pathname + "-extra",
    pathname.replace("/capabilities", "/messages"),
    pathname.replace("/capabilities", "/runs"),
    pathname.replace(sourceId, ""), pathname.replace(sourceId, "bad_id"),
  ]) assert.deepEqual(readCollectionsFor(path), workspace, path);
});

test("The focused model preserves the full-model response bytes and stored values", async () => {
  for (const reports of [
    [],
    [{ sourceId, kind: "reconciliation", report: { capturedAt: "2000-01-01T00:00:00.000Z" } }],
    [{ sourceId, kind: "reconciliation", report: { capturedAt: "2099-01-01T00:00:00.000Z" } }],
    [{ sourceId: otherId, kind: "reconciliation", report: { capturedAt: "2099-01-01T00:00:00.000Z" } }],
  ]) {
    const focused = model({ reports }), full = model({ focused: false, reports });
    const before = structuredClone(focused.data);
    const actual = await capabilities(focused), previous = await capabilities(full);
    assert.equal(JSON.stringify(actual), JSON.stringify(previous));
    assert.equal(actual.status, 200);
    assert.deepEqual(focused.data, before);
    assert.deepEqual([...focused.seen].sort(), ["accounting_sources", "integration_reports"]);
    assert.equal(actual.body.reconciliationDue, reports.some((r) => r.sourceId === sourceId && r.report.capturedAt.startsWith("2099")) ? false : true);
    assert.equal(JSON.stringify(actual.body).includes(token), false);
    assert.equal(JSON.stringify(actual.body).includes(source.tokenHash), false);
  }
});

test("Missing, wrong and foreign-source tokens remain unauthorized with the focused model", async () => {
  const otherToken = "synthetic-other-token";
  for (const key of ["", "wrong", otherToken]) {
    const f = model({ sources: [source, { ...source, id: otherId, tokenHash: tokenHash(otherToken) }] });
    const before = structuredClone(f.data), response = await capabilities(f, { key });
    assert.equal(response.status, 401);
    assert.equal(response.body.code, "UNAUTHORIZED_SOURCE");
    assert.deepEqual([...f.seen], ["accounting_sources"]);
    assert.deepEqual(f.data, before);
  }
});

test("Unknown and inactive sources remain unauthorized before loading reconciliation facts", async () => {
  for (const [sources, id] of [[[source], otherId], [[{ ...source, active: false }], sourceId]]) {
    const f = model({ sources }), response = await capabilities(f, { id });
    assert.equal(response.status, 401);
    assert.equal(response.body.code, "UNAUTHORIZED_SOURCE");
    assert.deepEqual([...f.seen], ["accounting_sources"]);
  }
});

test("Environment and method guards keep their original status and response bytes", async () => {
  for (const options of [{ environment: "test" }, { method: "POST" }]) {
    const focused = model(), full = model({ focused: false });
    const actual = await capabilities(focused, options);
    assert.equal(JSON.stringify(actual), JSON.stringify(await capabilities(full, options)));
    assert.equal(actual.status, options.method ? 405 : 409);
    if (!options.method) assert.equal(actual.body.code, "ENVIRONMENT_MISMATCH");
    assert.deepEqual([...focused.seen], ["accounting_sources"]);
  }
});

test("The shared user-auth preflight rejects an opaque source token without a session lookup", async () => {
  let lookups = 0;
  const service = createAuthSessionsService({
    db: { authFindSession() { lookups++; assert.fail("Source token is not a user access token"); } },
    config: { jwtSecret: "synthetic-test-secret" }, sanitizeUser: (value) => value,
  });
  assert.equal(await service.authenticateAccess(token), null);
  assert.equal(lookups, 0);
});
