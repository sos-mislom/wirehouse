import test from "node:test";
import assert from "node:assert/strict";
import { createClientDiagnosticReporter } from "../apps/web/src/platform/client-diagnostic-lifecycle.ts";
const turn = () => new Promise((r) => setImmediate(r));
test("Client telemetry sends coded scalars only, rate-limits events, follows token rotation and fences logout/account changes", async () => {
  let now = Date.parse("2026-11-29T12:00:00Z"),
    session = {
      userId: "person-a",
      sessionId: "family-a",
      token: "fixture-access-only",
      expiresAt: new Date(now + 900000).toISOString(),
    };
  const requests = [];
  let finish;
  const reporter = createClientDiagnosticReporter({
    url: "https://fixture.invalid/api/diagnostics",
    identity: { userId: "person-a", sessionId: "family-a" },
    platform: "android",
    releaseVersion: "0.5.1",
    clock: () => now,
    session: () => session,
    fetchImpl: (url, options) => {
      requests.push({ url, ...options });
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  reporter.report("runtime", {
    message: "unsafe-user-text",
    token: "never-serialize",
    stack: "never-serialize",
    url: "never-serialize",
  });
  assert.equal(requests.length, 0);
  reporter.report("runtime");
  reporter.report("runtime");
  reporter.report("unhandled_rejection");
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].body), {
    kind: "runtime",
    platform: "android",
    releaseVersion: "0.5.1",
  });
  assert.doesNotMatch(
    requests[0].body,
    /unsafe|serialize|fixture-access|person-a|family-a/,
  );
  assert.equal(requests[0].credentials, "omit");
  assert.match(requests[0].headers["X-Trace-ID"], /^[a-f0-9]{32}$/);
  finish(new Response(null, { status: 204 }));
  await turn();
  now += 29999;
  reporter.report("runtime");
  assert.equal(requests.length, 1);
  now += 1;
  session = { ...session, token: "rotated-fixture-access" };
  reporter.report("network_exhausted");
  assert.equal(requests.length, 2);
  assert.equal(
    requests[1].headers.Authorization,
    "Bearer rotated-fixture-access",
  );
  const signal = requests[1].signal;
  reporter.dispose();
  assert.equal(signal.aborted, true);
  now += 60000;
  reporter.report("runtime");
  assert.equal(requests.length, 2);
  const other = createClientDiagnosticReporter({
    url: "https://fixture.invalid/api/diagnostics",
    identity: { userId: "person-a", sessionId: "family-a" },
    platform: "web",
    releaseVersion: "unsafe/name?token=1",
    clock: () => now,
    session: () => session,
    fetchImpl: async (_, opts) => {
      requests.push(opts);
      return new Response(null, { status: 204 });
    },
  });
  other.report("network_exhausted", {
    userId: "old-person",
    sessionId: "old-family",
  });
  assert.equal(requests.length, 2);
  session = null;
  other.report("runtime");
  assert.equal(requests.length, 2);
  session = {
    userId: "person-b",
    sessionId: "family-b",
    token: "other-fixture",
    expiresAt: new Date(now + 900000).toISOString(),
  };
  other.report("runtime");
  assert.equal(requests.length, 2);
  session = {
    userId: "person-a",
    sessionId: "family-a",
    token: "restored-fixture",
    expiresAt: new Date(now + 900000).toISOString(),
  };
  other.report("runtime");
  await turn();
  assert.equal(requests.length, 3);
  assert.equal(JSON.parse(requests[2].body).releaseVersion, "unknown");
  other.dispose();
});
test("Diagnostic failures never retry or throw into the application; expired/invalid sessions never send", async () => {
  let calls = 0,
    now = 100000;
  const options = {
    url: "/api/diagnostics",
    identity: { userId: "a", sessionId: "s" },
    platform: "web",
    releaseVersion: "unknown",
    clock: () => now,
    session: () => ({
      userId: "a",
      sessionId: "s",
      token: "fixture",
      expiresAt: new Date(now + 900000).toISOString(),
    }),
    fetchImpl: async () => {
      calls++;
      throw Error("fixture-only");
    },
  };
  const reporter = createClientDiagnosticReporter(options);
  reporter.report("runtime");
  await turn();
  assert.equal(calls, 1);
  reporter.report("runtime");
  await turn();
  assert.equal(calls, 1);
  reporter.dispose();
  for (const expiresAt of ["invalid", new Date(now - 1).toISOString()]) {
    const r = createClientDiagnosticReporter({
      ...options,
      session: () => ({ ...options.session(), expiresAt }),
    });
    r.report("runtime");
    assert.equal(calls, 1);
    r.dispose();
  }
  const sync = createClientDiagnosticReporter({
    ...options,
    fetchImpl: () => {
      throw Error("fixture-only");
    },
  });
  assert.doesNotThrow(() => sync.report("runtime"));
  sync.dispose();
  const invalid = createClientDiagnosticReporter({
    ...options,
    session: () => {
      throw Error("fixture-only");
    },
  });
  assert.doesNotThrow(() => invalid.report("runtime"));
  invalid.dispose();
});
