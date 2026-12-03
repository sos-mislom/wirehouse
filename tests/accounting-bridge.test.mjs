import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { fixture } from "./fixtures.mjs";
import {
  saveSource,
  rotateSourceToken,
  enqueueExchange,
} from "../apps/api/src/domain/accounting.js";
import { createAccountingRoutes } from "../apps/api/src/routes/accounting.js";

function setup() {
  const f = fixture();
  const source = saveSource(f.db, f.admin, null, {
    name: "1C test",
    active: true,
    environment: "test",
  });
  const { token } = rotateSourceToken(f.db, source.id);
  const route = createAccountingRoutes({
    db: f.db,
    exchangeEnvironment: "test",
    requireAuth: () => {
      throw Error("Machine endpoint entered user authorization");
    },
    ok: (response, body) => Object.assign(response, { status: 200, body }),
    json: (response, status, body) => Object.assign(response, { status, body }),
  });
  const call = async (
    suffix,
    method = "GET",
    body,
    key = token,
    id = source.id,
  ) => {
    const url = new URL(
      `http://localhost/api/integrations/accounting/${id}${suffix}`,
    );
    const request = Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    );
    Object.assign(request, {
      method,
      url: url.pathname,
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
    });
    const response = {};
    assert.equal(await route(request, response, url), true);
    return response;
  };
  return { ...f, source, token, call };
}

test("Run heartbeat is source-authenticated, replay-safe and preserves the configuration revision", async () => {
  const f = setup();
  try {
    const source = () => f.db.getById("accounting_sources", f.source.id);
    const revision = source().updatedAt;
    const report = {
      runId: "run-1",
      status: "ok",
      error: null,
      sent: 7,
      received: 1,
      rejected: 0,
    };
    assert.equal((await f.call("/runs", "POST", report, "")).status, 401);
    assert.equal((await f.call("/runs", "POST", report)).status, 200);
    const first = source().lastSuccessfulAt;
    assert.ok(first);
    assert.equal(source().updatedAt, revision);
    await f.call("/runs", "POST", report);
    assert.equal(source().lastSuccessfulAt, first);
    await f.call("/runs", "POST", {
      ...report,
      runId: "run-2",
      status: "failed",
      error: "ONE_C_CONNECTION_FAILED",
    });
    assert.equal(source().lastError, "ONE_C_CONNECTION_FAILED");
    assert.equal(source().lastSuccessfulAt, first);
    assert.equal(
      (await f.call("/runs", "POST", { ...report, error: "secret password" }))
        .status,
      400,
    );
  } finally {
    f.cleanup();
  }
});

test("Machine capabilities authenticate their source, expose the environment and never expose source secrets", async () => {
  const f = setup();
  try {
    const response = await f.call("/capabilities");
    assert.equal(response.status, 200);
    assert.equal(response.body.sourceId, f.source.id);
    assert.equal(response.body.environment, "test");
    assert.equal(response.body.schemaVersion, 1);
    assert.ok(response.body.incomingKinds.includes("accounts"));
    assert.ok(response.body.outgoingKinds.includes("readings"));
    assert.equal(JSON.stringify(response.body).includes(f.token), false);
    assert.equal(response.body.tokenHash, undefined);
    assert.equal(
      (await f.call("/capabilities", "GET", undefined, "")).status,
      401,
    );
    assert.equal((await f.call("/capabilities", "POST", {})).status, 405);
    const other = saveSource(f.db, f.admin, null, {
      name: "Production",
      active: true,
      environment: "production",
    });
    const { token } = rotateSourceToken(f.db, other.id);
    assert.equal(
      (await f.call("/capabilities", "GET", undefined, token, other.id)).status,
      409,
    );
  } finally {
    f.cleanup();
  }
});

test("A readings-only adapter claims only its supported source events; legacy unfiltered claims still work", async () => {
  const f = setup();
  try {
    const reading = enqueueExchange(
      f.db,
      f.source.id,
      "readings",
      "reading-1",
      { value: 120 },
    );
    const work = enqueueExchange(f.db, f.source.id, "work_results", "work-1", {
      schemaVersion: 1,
    });
    const other = saveSource(f.db, f.admin, null, {
      name: "Other base",
      active: true,
      environment: "test",
    });
    const foreign = enqueueExchange(f.db, other.id, "readings", "reading-1", {
      value: 999,
    });
    const response = await f.call("/outbox/claim", "POST", {
      limit: 50,
      kinds: ["readings"],
    });
    assert.equal(response.status, 200);
    assert.deepEqual(
      response.body.items.map((r) => r.id),
      [reading.id],
    );
    assert.equal(reading.attempts, 1);
    assert.equal(work.attempts, 0);
    assert.equal(foreign.attempts, 0);
    const legacy = await f.call("/outbox/claim", "POST", { limit: 50 });
    assert.deepEqual(
      legacy.body.items.map((r) => r.id),
      [work.id],
    );
  } finally {
    f.cleanup();
  }
});

test("Invalid capability selections and claim methods cannot mutate delivery attempts", async () => {
  const f = setup();
  try {
    const row = enqueueExchange(f.db, f.source.id, "readings", "reading-1", {});
    for (const body of [
      { limit: 1, kinds: [] },
      { limit: 1, kinds: ["unknown"] },
      { limit: 101, kinds: ["readings"] },
      { limit: "1", kinds: ["readings"] },
    ]) {
      assert.equal((await f.call("/outbox/claim", "POST", body)).status, 400);
      assert.equal(row.attempts, 0);
    }
    assert.equal((await f.call("/outbox/claim")).status, 405);
    assert.equal(row.attempts, 0);
  } finally {
    f.cleanup();
  }
});

test("Meter registration is advertised but delivered only to an explicitly capable claimant", async () => {
  const f = setup();
  try {
    assert.ok(
      (await f.call("/capabilities")).body.outgoingKinds.includes(
        "meter_registrations",
      ),
    );
    const registration = enqueueExchange(
        f.db,
        f.source.id,
        "meter_registrations",
        "meter-registration-1",
        { schemaVersion: 1 },
      ),
      reading = enqueueExchange(
        f.db,
        f.source.id,
        "readings",
        "reading-modern",
        { value: 120 },
      );
    const legacy = await f.call("/outbox/claim", "POST", { limit: 50 });
    assert.deepEqual(
      legacy.body.items.map((row) => row.id),
      [reading.id],
    );
    assert.equal(registration.attempts, 0);
    const fourKind = await f.call("/outbox/claim", "POST", {
      limit: 50,
      kinds: ["readings", "work_results", "work_reopened", "service_acts"],
    });
    assert.deepEqual(fourKind.body.items, []);
    assert.equal(registration.attempts, 0);
    const modern = await f.call("/outbox/claim", "POST", {
      limit: 50,
      kinds: [
        "readings",
        "work_results",
        "work_reopened",
        "service_acts",
        "meter_registrations",
      ],
    });
    assert.deepEqual(
      modern.body.items.map((row) => row.id),
      [registration.id],
    );
    assert.equal(registration.attempts, 1);
  } finally {
    f.cleanup();
  }
});

test("Source polling backs off after a lost ACK, stops at eight attempts and accepts a late confirmation", async (t) => {
  const f = setup();
  t.after(f.cleanup);
  const event = enqueueExchange(f.db, f.source.id, "work_results", "photo-report", {});
  const claim = () => f.call("/outbox/claim", "POST", { limit: 1 });
  for (let attempt = 1; attempt <= 8; attempt++) {
    const start = Date.now();
    const response = await claim();
    assert.deepEqual(response.body.items.map(row => row.messageId), ["photo-report"]);
    const scheduled = Date.parse(event.nextAttemptAt);
    const delay = Math.min(3600, 60 * 2 ** (attempt - 1)) * 1000;
    assert.ok(scheduled >= start + delay && scheduled <= Date.now() + delay);
    assert.deepEqual((await claim()).body.items, []);
    if (attempt === 2) {
      const ack = await f.call(`/outbox/${event.id}/ack`, "POST", { accepted: false, error: "NATIVE_OPERATION_FAILED" });
      assert.equal(ack.body.item.status, "failed");
      assert.ok(Date.parse(ack.body.item.nextAttemptAt) >= start + delay);
    }
    event.nextAttemptAt = "2000-01-01T00:00:00.000Z";
  }
  assert.deepEqual((await claim()).body.items, []);
  assert.equal(event.status, "failed");
  assert.equal(event.attempts, 8);
  assert.equal(event.nextAttemptAt, null);
  const late = await f.call(`/outbox/${event.id}/ack`, "POST", { accepted: true });
  assert.equal(late.body.item.status, "applied");
  assert.deepEqual((await claim()).body.items, []);
  assert.equal(f.db.data.exchange_outbox.length, 1);
});

test("An exhausted pending message enters the error queue even if the source never ACKs", async (t) => {
  const f = setup(); t.after(f.cleanup);
  const event = enqueueExchange(f.db, f.source.id, "work_results", "lost-connection", {});
  event.attempts = 8;
  event.nextAttemptAt = "2000-01-01T00:00:00.000Z";
  const { retryExchange } = await import("../apps/api/src/domain/exchange-worker.js");
  retryExchange(f.db, "test");
  assert.deepEqual([event.status,event.error,event.nextAttemptAt], ["failed","ACCOUNTING_ACK_TIMEOUT",null]);
  assert.deepEqual((await f.call("/outbox/claim", "POST", { limit: 1 })).body.items, []);
});
