import test from "node:test";
import assert from "node:assert/strict";
import { parseRealtimeServerMessage } from "../packages/contracts/src/realtime.ts";
import { QueryClient } from "../apps/web/src/realtime/query-client.ts";
import {
  ApiError,
  completeActiveRead,
  isRequestCancelled,
  normalizeRequestError,
  validationMessage,
} from "../apps/web/src/api/read-errors.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
test("Only a matching bootstrap snapshot skips the redundant workspace read", async t => {
  const cursor = { epoch: "5b93244f-280c-4229-89db-500f01bdecad", revision: "50" };
  let calls = 0;
  const client = new QueryClient(async (_token, path, _signal, revision) => {
    calls++;
    if (path === "/api/tickets") revision(cursor.epoch + ":50");
    return [];
  }, 1);
  t.after(() => client.dispose());
  for (const path of ["/api/tickets", "/api/operations"]) {
    await client.request("a", path);
    t.after(client.subscribe("a", path, () => {}));
  }
  client.invalidate("a", undefined, cursor);
  await sleep(20);
  assert.equal(calls, 3, "the unversioned response must be refreshed");
  client.invalidate("a", undefined, { ...cursor, revision: "51" });
  await sleep(20);
  assert.equal(calls, 5);
  client.invalidate("a", ["workspace"]);
  await sleep(20);
  assert.equal(calls, 6, "ordinary changes always refresh");
});

test("An initial checkpoint racing an in-flight read reconciles the actual returned version", async t => {
  for (const match of [true, false]) {
    const cursor = { epoch: "5b93244f-280c-4229-89db-500f01bdecad", revision: "50" };
    let calls = 0;
    const client = new QueryClient(async (_token, _path, _signal, stamp) => {
      calls++;
      stamp(cursor.epoch + (match ? ":50" : ":49"));
      return [];
    }, 1);
    t.after(() => client.dispose());
    t.after(client.subscribe("a", "/api/tickets", () => {}));
    const pending = client.request("a", "/api/tickets");
    client.invalidate("a", undefined, cursor);
    await pending;
    await sleep(20);
    assert.equal(calls, match ? 1 : 2);
  }
});
test('Search failure metadata distinguishes offline from denied access and clears after a successful read',async(t)=>{
  let failure=Object.assign(new Error('Нет сети'),{status:0});
  const client=new QueryClient(async()=>{if(failure)throw failure;return {ids:['own']};});
  t.after(()=>client.dispose());
  const path='/api/search?kind=tickets&q=лампа';
  assert.equal(client.errorStatus('a',path),undefined);
  await assert.rejects(client.request('a',path));
  assert.equal(client.errorStatus('a',path),0);
  failure=Object.assign(new Error('Нет доступа'),{status:403});
  await assert.rejects(client.request('a',path,true));
  assert.equal(client.errorStatus('a',path),403);
  assert.equal(client.snapshot('a',path).data,undefined);
  assert.equal(client.errorStatus('b',path),undefined);
  failure=null;
  assert.deepEqual(await client.request('a',path,true),{ids:['own']});
  assert.equal(client.errorStatus('a',path),undefined);
});
test('Cancelled obsolete search is not converted into an offline fallback',async(t)=>{
  const client=new QueryClient((_token,_path,signal)=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('Aborted')),{once:true})));
  t.after(()=>client.dispose());
  const path='/api/search?kind=tickets&q=old',stop=client.subscribe('a',path,()=>{});
  await sleep(10);stop();await sleep(10);
  assert.equal(client.errorStatus('a',path),undefined);
  assert.equal(client.snapshot('a',path).error,'');
  assert.equal(client.snapshot('a',path).loading,false);
});
test("Validation errors use visible field names and keep internal DTO paths out of user messages", () => {
  assert.equal(
    validationMessage([
      { path: "title", message: "Заполните поле" },
      { path: "description", message: "Заполните поле" },
      { path: "internalReference.privateId", message: "Проверьте значение" },
    ]),
    "Тема: Заполните поле; Описание: Заполните поле; Проверьте значение",
  );
  assert.equal(validationMessage(undefined), undefined);
});
const until = async (fn) => {
  for (let i = 0; i < 150; i++) {
    if (fn()) return;
    await sleep(10);
  }
  assert.fail("Condition timeout");
};

test("Repeated navigation shares fresh reference reads only across a healthy live session", async (t) => {
  let live = true;
  const reads = [];
  const client = new QueryClient(async (token, path) => {
    reads.push([token, path]);
    return reads.length;
  }, 5);
  client.canReuseOnRemount = (token) => live && token === "a";
  t.after(() => client.dispose());
  const open = async (path, token = "a") => {
    const stop = client.subscribe(token, path, () => {});
    await sleep(10);
    assert.equal(client.snapshot(token, path).loading, false);
    stop();
  };
  // Opening building plans and the floor selector, then documents and personal accounts.
  for (let i = 0; i < 3; i++) {
    await open("/api/structure");
    await open("/api/accounting");
  }
  assert.equal(reads.length, 2);
  client.invalidate("a", ["structure"]);
  await open("/api/structure");
  await open("/api/accounting");
  assert.equal(reads.length, 3);
  await client.request("a", "/api/accounting", true);
  assert.equal(reads.length, 4);
  live = false;
  await open("/api/accounting");
  assert.equal(reads.length, 5);
  await open("/api/accounting", "b");
  assert.equal(reads.length, 6);
  client.clearExcept(null);
  assert.equal(client.snapshot("a", "/api/accounting").data, undefined);
});

test("The remount window expires from the successful read; rejections and detail queries always revalidate", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  let reads = 0, denied = false;
  const client = new QueryClient(async () => {
    reads++;
    if (denied) throw Object.assign(new Error("Forbidden"), { status: 403 });
    return { scoped: true };
  });
  client.canReuseOnRemount = () => true;
  t.after(() => client.dispose());
  const visit = async (path) => {
    const stop = client.subscribe("a", path, () => {});
    await sleep(10);
    stop();
  };
  const register = "/api/ticket-types?propertyId=first";
  await visit(register);
  t.mock.timers.tick(14_000);
  await visit(register);
  assert.equal(reads, 1);
  t.mock.timers.tick(1_000);
  denied = true;
  await visit(register);
  assert.equal(reads, 2);
  assert.equal(client.snapshot("a", register).data, undefined);
  denied = false;
  await visit(register);
  assert.equal(reads, 3);
  await visit("/api/ticket-types?propertyId=second");
  await visit("/api/tickets/one/comments");
  await visit("/api/tickets/one/comments");
  assert.equal(reads, 6);
  t.mock.timers.setTime(Date.UTC(2026, 11, 3, 23, 59, 59));
  await visit("/api/accounting");
  t.mock.timers.tick(1_000);
  await visit("/api/accounting");
  assert.equal(reads, 8, "Date-scoped access is rechecked on the new UTC date");
});

test("Live queries share in-flight reads and coalesce a burst with one follow-up for concurrent commits", async (t) => {
  const responses = [],
    reads = [];
  const client = new QueryClient((_token, path) => {
    reads.push(path);
    return new Promise((resolve) => responses.push(resolve));
  }, 10);
  t.after(() => client.dispose());
  const stops = [
    client.subscribe("user", "/api/maintenance", () => {}),
    client.subscribe("user", "/api/maintenance", () => {}),
  ];
  t.after(() => stops.forEach((stop) => stop()));
  await until(() => responses.length === 1);
  responses.shift()({ value: 1 });
  await until(() => !client.snapshot("user", "/api/maintenance").loading);
  for (let i = 0; i < 200; i++) client.invalidate("user", ["maintenance"]);
  await until(() => reads.length === 2);
  for (let i = 0; i < 200; i++) client.invalidate("user", ["maintenance"]);
  await sleep(20);
  assert.equal(reads.length, 2, "No overlapping requests");
  responses.shift()({ value: 2 });
  await until(() => reads.length === 3);
  responses.shift()({ value: 3 });
  await until(
    () => client.snapshot("user", "/api/maintenance").data?.value === 3,
  );
  await sleep(30);
  assert.equal(reads.length, 3);
});

test("Invalidation targets query resources and never crosses sessions or search keys", async (t) => {
  const reads = [];
  const client = new QueryClient(async (token, path) => {
    reads.push([token, path]);
    return { token, path };
  }, 5);
  t.after(() => client.dispose());
  const stops = [
    client.subscribe("a", "/api/audit?q=first", () => {}),
    client.subscribe("a", "/api/maintenance", () => {}),
    client.subscribe("b", "/api/audit?q=first", () => {}),
  ];
  t.after(() => stops.forEach((stop) => stop()));
  await until(() => reads.length === 3);
  client.invalidate("a", ["audit"]);
  await until(() => reads.length === 4);
  assert.deepEqual(reads[3], ["a", "/api/audit?q=first"]);
  assert.equal(client.snapshot("a", "/api/audit?q=second").data, undefined);
});

test("Temporary read failures retry automatically and access failures remove cached private data", async (t) => {
  let calls = 0,
    fail = true,
    denied = false,
    loggedOut = 0;
  const client = new QueryClient(async () => {
    calls++;
    if (denied) throw Object.assign(new Error("Expired"), { status: 401 });
    if (fail) {
      fail = false;
      throw Object.assign(new Error("Unavailable"), { status: 503 });
    }
    return { secret: "scoped" };
  }, 5);
  client.onUnauthorized = () => loggedOut++;
  t.after(() => client.dispose());
  const stop = client.subscribe("a", "/api/accounting", () => {});
  t.after(stop);
  await until(() => client.snapshot("a", "/api/accounting").error);
  assert.match(client.snapshot("a", "/api/accounting").error, /автоматически/);
  await until(() => client.snapshot("a", "/api/accounting").data?.secret);
  assert.equal(calls, 2);
  denied = true;
  client.invalidate("a");
  await until(() => loggedOut === 1);
  assert.equal(client.snapshot("a", "/api/accounting").data, undefined);
  await sleep(30);
  assert.equal(calls, 3, "No retry for authentication failures");
});

test("Unsubscribing cancels obsolete requests and remounting recovers without hanging", async (t) => {
  let calls = 0;
  const client = new QueryClient((_token, _path, signal) => {
    calls++;
    if (calls > 1) return Promise.resolve({ current: true });
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("Aborted")), {
        once: true,
      }),
    );
  }, 5);
  t.after(() => client.dispose());
  const stop = client.subscribe("a", "/api/audit?q=old", () => {});
  await until(() => calls === 1);
  stop();
  const remount = client.subscribe("a", "/api/audit?q=old", () => {});
  t.after(remount);
  await until(() => client.snapshot("a", "/api/audit?q=old").data?.current);
  assert.equal(calls, 2);
});

test("Cancelling inactive ticket threads never reaches an imperative user-error callback", async (t) => {
  for (const suffix of ["comments", "attachments", "history"]) {
    const path = `/api/tickets/ticket-a/${suffix}`;
    const userErrors = [];
    let calls = 0;
    const client = new QueryClient((_token, _path, signal) => {
      calls++;
      if (calls > 1) return Promise.resolve({ items: ["current"] });
      return new Promise((_resolve, reject) => {
        const cancel = () =>
          reject(new Error("Underlying transport cancelled"));
        if (signal.aborted) cancel();
        else signal.addEventListener("abort", cancel, { once: true });
      });
    }, 5);
    t.after(() => client.dispose());
    const stop = client.subscribe("user", path, () => {
      const error = client.snapshot("user", path).error;
      if (error) userErrors.push(error);
    });
    const refresh = completeActiveRead(async () => {
      await client.request("user", path, true);
    }).catch((error) => userErrors.push(error.message));
    await until(() => calls === 1);
    stop();
    await refresh;
    assert.deepEqual(userErrors, [], suffix);
    assert.equal(client.snapshot("user", path).loading, false);
    const remount = client.subscribe("user", path, () => {});
    t.after(remount);
    await until(
      () => client.snapshot("user", path).data?.items[0] === "current",
    );
    assert.equal(calls, 2);
  }
});

test("Native browser cancellation and superseded read failures recover without publishing user errors", async (t) => {
  for (const nativeAbort of [true, false]) {
    const userErrors = [];
    let calls = 0,
      rejectFirst;
    const client = new QueryClient(() => {
      calls++;
      if (calls > 1) return Promise.resolve({ current: true });
      return new Promise((_resolve, reject) => {
        rejectFirst = reject;
      });
    }, 5);
    t.after(() => client.dispose());
    const stop = client.subscribe("user", "/api/tickets", () => {
      const error = client.snapshot("user", "/api/tickets").error;
      if (error) userErrors.push(error);
    });
    t.after(stop);
    await until(() => calls === 1);
    if (!nativeAbort) client.invalidate("user");
    rejectFirst(
      nativeAbort
        ? new DOMException("signal is aborted without reason", "AbortError")
        : new TypeError("Superseded transport failure"),
    );
    await until(() => client.snapshot("user", "/api/tickets").data?.current);
    assert.deepEqual(userErrors, []);
    assert.equal(calls, 2);
  }
});

test("Real network and access failures still reach the user and 403 evicts private cache even after supersession", async (t) => {
  let failure;
  const client = new QueryClient(async () => {
    if (failure) throw failure;
    return { privateValue: "scoped fixture" };
  }, 5);
  t.after(() => client.dispose());
  await client.request("user", "/api/accounting");
  const userErrors = [];
  const refresh = () =>
    completeActiveRead(async () => {
      await client.request("user", "/api/accounting", true);
    }).catch((error) => userErrors.push(error.message));
  failure = new TypeError("Failed to fetch");
  await refresh();
  assert.match(
    client.snapshot("user", "/api/accounting").error,
    /Failed to fetch/,
  );
  assert.equal(
    client.snapshot("user", "/api/accounting").data.privateValue,
    "scoped fixture",
  );
  failure = Object.assign(new Error("Access denied"), { status: 403 });
  const denied = refresh();
  client.invalidate("user");
  await denied;
  assert.deepEqual(userErrors, ["Failed to fetch", "Access denied"]);
  assert.equal(client.snapshot("user", "/api/accounting").data, undefined);
  assert.match(
    client.snapshot("user", "/api/accounting").error,
    /Access denied/,
  );
});

test("Cancellation detection does not silence deadlines or similarly worded real errors", () => {
  assert.equal(
    isRequestCancelled(new DOMException("Cancelled", "AbortError")),
    true,
  );
  assert.equal(
    isRequestCancelled(new DOMException("Deadline", "TimeoutError")),
    false,
  );
  assert.equal(
    isRequestCancelled(new TypeError("signal is aborted without reason")),
    false,
  );
  assert.equal(
    isRequestCancelled(Object.assign(new Error("Forbidden"), { status: 403 })),
    false,
  );
  const deadline = new DOMException("Deadline", "TimeoutError");
  const signal = AbortSignal.abort(deadline);
  assert.equal(isRequestCancelled(deadline, signal), false);
});

test("API transport messages are readable while original causes and domain validation stay intact", () => {
  const transport = new TypeError("Failed to fetch");
  const network = normalizeRequestError(transport);
  assert.ok(network instanceof ApiError);
  assert.match(network.message, /Не удалось связаться с сервером/);
  assert.equal(network.code, "NETWORK_ERROR");
  assert.equal(network.status, 0);
  assert.equal(network.cause, transport);
  const deadline = new DOMException("signal timed out", "TimeoutError");
  const timeout = normalizeRequestError(deadline);
  assert.match(timeout.message, /Сервер не ответил вовремя/);
  assert.equal(timeout.code, "REQUEST_TIMEOUT");
  assert.equal(timeout.status, 0);
  assert.equal(timeout.cause, deadline);
  assert.equal(isRequestCancelled(timeout), false);
  for (const status of [400, 403]) {
    const domain = new ApiError("Серверное сообщение", status, "DOMAIN_RULE", [
      { path: "title", message: "Заполните название" },
    ]);
    assert.equal(normalizeRequestError(domain), domain);
    assert.equal(domain.fields[0].message, "Заполните название");
  }
  const cancelled = normalizeRequestError(
    new DOMException("Aborted", "AbortError"),
  );
  assert.equal(isRequestCancelled(cancelled), true);
});

test("Realtime protocol rejects malformed, unknown and oversized invalidations", () => {
  const cursor = {
    epoch: "00000000-0000-4000-8000-000000000001",
    revision: "9007199254740993",
  };
  assert.deepEqual(parseRealtimeServerMessage({ type: "state", cursor }), {
    type: "state",
    cursor,
  });
  for (const invalid of [
    { type: "state", cursor: { ...cursor, revision: 1 } },
    { type: "state", cursor: { ...cursor, revision: "-1" } },
    { type: "ready", protocol: 2, cursor, resources: ["workspace"] },
    { type: "invalidate", cursor, resources: ["unknown"] },
    { type: "invalidate", cursor, resources: Array(100).fill("workspace") },
    {
      type: "invalidate",
      cursor,
      resources: ["workspace"],
      record: { secret: true },
    },
  ])
    assert.equal(parseRealtimeServerMessage(invalid), null);
});
