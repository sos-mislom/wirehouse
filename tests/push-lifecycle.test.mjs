import test from "node:test";
import assert from "node:assert/strict";
import {
  createPushLifecycle,
  parseNativeNotificationTarget,
} from "../apps/web/src/platform/push-lifecycle.ts";
const ticket = {
  entityType: "ticket",
  entityId: "9fd4e528-1b85-4316-8a34-a585cdb74089",
  type: "ticket_updated",
};
const reading = {
  entityType: "reading_submission",
  entityId: "263de68a-56ad-4069-a1f5-461da8c163ed",
  type: "reading_accepted",
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
const bind = (lifecycle, token, opened, received = () => {}) =>
  lifecycle.bind({ token, open: (target) => opened.push(target), received });

test("Access rotation preserves pending native tap for the same session only", async () => {
  const credential = (sid, generation) =>
    `x.${Buffer.from(JSON.stringify({ sub: "worker-a", sid, generation })).toString("base64url")}.x`;
  const opened = [];
  let online = false;
  const lifecycle = createPushLifecycle(async () => {
    if (!online) throw Error("offline");
    return true;
  });
  bind(lifecycle, credential("session-a", 1), opened);
  lifecycle.tap("rotation-pending", ticket);
  await tick();
  online = true;
  bind(lifecycle, credential("session-a", 2), opened);
  await tick();
  assert.deepEqual(opened, [ticket]);
  online = false;
  lifecycle.tap("another-pending", reading);
  await tick();
  online = true;
  bind(lifecycle, credential("session-b", 1), opened);
  await tick();
  assert.deepEqual(
    opened,
    [ticket],
    "New login family cannot consume an old family tap",
  );
});

test("Cold tap waits for authentication and recipient authorization; duplicate opens once", async () => {
  const calls = [],
    opened = [];
  const lifecycle = createPushLifecycle(async (token, target) => {
    calls.push({ token, target });
    return true;
  });
  lifecycle.tap("native-1", ticket);
  await tick();
  assert.equal(calls.length, 0);
  bind(lifecycle, "worker-a", opened);
  await tick();
  assert.deepEqual(opened, [ticket]);
  lifecycle.tap("native-1", ticket);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(opened.length, 1);
});
test("Reading tap routes the exact submission and foreground arrival only refreshes", async () => {
  const opened = [];
  let refreshed = 0;
  const lifecycle = createPushLifecycle(async () => true);
  bind(lifecycle, "worker-a", opened, () => refreshed++);
  lifecycle.received();
  assert.equal(refreshed, 1);
  assert.deepEqual(opened, []);
  lifecycle.tap("native-reading", reading);
  await tick();
  assert.deepEqual(opened, [reading]);
});

test("Later notifications for the same entity open again when their native message IDs differ", async () => {
  const opened = [];
  const lifecycle = createPushLifecycle(async () => true);
  bind(lifecycle, "worker-a", opened);
  lifecycle.tap("ticket-assigned-native-id", ticket);
  await tick();
  lifecycle.tap("ticket-completed-native-id", ticket);
  await tick();
  assert.deepEqual(opened, [ticket, ticket]);
});
test("A different recipient or deleted notification never opens an entity", async () => {
  const opened = [];
  const lifecycle = createPushLifecycle(async () => false);
  bind(lifecycle, "unrelated-user", opened);
  lifecycle.tap("native-foreign", ticket);
  await tick();
  assert.deepEqual(opened, []);
});
test("An account switch invalidates a successful but late authorization result", async () => {
  const pending = deferred(),
    openedA = [],
    openedB = [];
  const lifecycle = createPushLifecycle(() => pending.promise);
  const release = bind(lifecycle, "worker-a", openedA);
  lifecycle.tap("native-before-switch", ticket);
  release();
  bind(lifecycle, "worker-b", openedB);
  pending.resolve(true);
  await tick();
  assert.deepEqual(openedA, []);
  assert.deepEqual(openedB, []);
});
test("Normal sign-out drops pending references and prevents stale callbacks", async () => {
  const pending = deferred(),
    opened = [];
  const lifecycle = createPushLifecycle(() => pending.promise);
  bind(lifecycle, "worker-a", opened);
  lifecycle.tap("native-before-logout", ticket);
  lifecycle.clear();
  pending.resolve(true);
  await tick();
  assert.equal(lifecycle.isCurrent("worker-a"), false);
  assert.deepEqual(opened, []);
});
test("Offline tap retries on resume without polling or duplicate navigation", async () => {
  let attempts = 0;
  const opened = [];
  const lifecycle = createPushLifecycle(async () => {
    if (++attempts === 1) throw new TypeError("offline");
    return true;
  });
  bind(lifecycle, "worker-a", opened);
  lifecycle.tap("offline-tap", ticket);
  await tick();
  assert.equal(attempts, 1);
  assert.deepEqual(opened, []);
  await lifecycle.resume();
  await lifecycle.resume();
  assert.equal(attempts, 2);
  assert.deepEqual(opened, [ticket]);
});
test("StrictMode cleanup/rebind preserves the same account's retained cold tap", async () => {
  const first = deferred(),
    opened = [];
  let calls = 0;
  const lifecycle = createPushLifecycle(async () =>
    ++calls === 1 ? first.promise : true,
  );
  lifecycle.tap("cold-strict", ticket);
  const release = bind(lifecycle, "worker-a", opened);
  release();
  bind(lifecycle, "worker-a", opened);
  first.resolve(true);
  await tick();
  await tick();
  assert.deepEqual(opened, [ticket]);
  assert.equal(calls, 2);
});
test("Payload accepts only opaque supported references and discards URLs/free-form metadata", () => {
  assert.deepEqual(
    parseNativeNotificationTarget({
      ...ticket,
      url: "https://evil.example",
      title: "private",
      inboxItem: { id: "attacker-supplied-delivery", unread: true },
    }),
    ticket,
  );
  for (const value of [
    null,
    [],
    { ...ticket, entityId: "../../other" },
    { ...ticket, entityType: "user" },
    { entityId: ticket.entityId },
  ])
    assert.equal(parseNativeNotificationTarget(value), undefined);
});

test("Statement and document taps retain opaque exact references without changing authentication or recipient checks", async () => {
  for (const [entityType, type] of [
    ["account_statement", "statement_updated"],
    ["document", "document_added"],
  ]) {
    const target = { entityType, entityId: ticket.entityId, type };
    assert.deepEqual(
      parseNativeNotificationTarget({
        ...target,
        amount: 999,
        url: "https://private.invalid",
      }),
      target,
    );
    const opened = [];
    const lifecycle = createPushLifecycle(async (_, candidate) => {
      assert.deepEqual(candidate, target);
      return false;
    });
    lifecycle.tap(entityType, target);
    bind(lifecycle, "scoped-user", opened);
    await tick();
    assert.deepEqual(
      opened,
      [],
      "A syntactically valid finance/document reference is never sufficient authorization",
    );
  }
});
