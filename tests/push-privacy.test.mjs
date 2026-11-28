import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createPushService,
  privatePushMessage,
} from "../apps/api/src/services/push.js";

const sensitive = {
  title: "Иван Петров · договор А-123",
  body: "Адрес: Москва, Ленина 10; долг 50000 рублей; код 123456",
  data: {
    type: "ticket_comment_added",
    entityType: "ticket",
    entityId: "30a6d43f-6fe4-4999-8504-030832412191",
    title: "Иван Петров",
    message: "долг 50000 рублей",
    address: "Москва, Ленина 10",
    amount: 50000,
    nested: { password: "123456" },
    deeplink: "https://example.test/?token=private-value",
  },
};

test("Lock screen copy is selected by a known event kind and never by free-form notification text", () => {
  const cases = [
    ["ticket_created", "Новая заявка"],
    ["ticket_updated", "Обновлена заявка"],
    ["ticket_comment_added", "Новое сообщение"],
  ];
  for (const [type, title] of cases) {
    const output = privatePushMessage({ ...sensitive.data, type });
    assert.equal(output.title, title);
    assert.equal(
      output.body,
      "Откройте приложение, чтобы посмотреть подробности.",
    );
    assert.deepEqual(output.data, {
      type,
      entityType: "ticket",
      entityId: sensitive.data.entityId,
    });
    for (const value of [
      "Иван",
      "Москва",
      "50000",
      "123456",
      "private-value",
      "https:",
    ])
      assert.equal(JSON.stringify(output).includes(value), false, value);
  }
});

test("Unknown kinds and unsupported entities cannot smuggle arbitrary text or links into provider data", () => {
  for (const type of [
    "Иван Петров: 50000 рублей",
    "toString",
    undefined,
    null,
    { private: "value" },
  ]) {
    const output = privatePushMessage({ ...sensitive.data, type });
    assert.equal(output.title, "Новое уведомление");
    assert.deepEqual(output.data, { type: "notification" });
  }
  for (const entityType of [
    "account",
    "lease",
    "user",
    "https://example.test",
    null,
  ]) {
    assert.deepEqual(
      privatePushMessage({ ...sensitive.data, entityType }).data,
      { type: "ticket_comment_added" },
    );
  }
  for (const entityId of [
    "../other-user",
    "id?token=secret",
    "id#section=admin",
    "Иван Петров",
    "a".repeat(101),
    123,
    null,
  ]) {
    assert.deepEqual(privatePushMessage({ ...sensitive.data, entityId }).data, {
      type: "ticket_comment_added",
    });
  }
  assert.deepEqual(privatePushMessage(null).data, { type: "notification" });
});

test("Reading push uses fixed private copy and only its authorized opaque reading target", () => {
  for (const [type, title] of [
    ["reading_submitted", "Новое показание"],
    ["reading_accepted", "Показание принято"],
    ["reading_rejected", "Показание отклонено"],
  ]) {
    const input = { ...sensitive.data, type, entityType: "reading_submission" };
    const actual = privatePushMessage(input);
    assert.equal(actual.title, title);
    assert.deepEqual(actual.data, {
      type,
      entityType: "reading_submission",
      entityId: sensitive.data.entityId,
    });
    assert.equal(JSON.stringify(actual).includes("50000"), false);
    assert.deepEqual(
      privatePushMessage({ ...input, entityType: "ticket" }).data,
      { type },
    );
  }
  assert.deepEqual(
    privatePushMessage({ ...sensitive.data, entityType: "reading_submission" })
      .data,
    { type: "ticket_comment_added" },
  );
});

test("Actual FCM request uses the private envelope while its caller's complete notification stays intact", async () => {
  const keys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const requests = [];
  const input = { ...structuredClone(sensitive), userIds: ["recipient"] };
  const before = structuredClone(input);
  const service = createPushService({
    config: {
      fcm: {
        projectId: "local-test",
        clientEmail: "local@test.invalid",
        privateKey: keys.privateKey.export({ type: "pkcs8", format: "pem" }),
        tokenUri: "https://mock.invalid/token",
        origin: "https://mock.invalid",
      },
      apns: null,
    },
    listDevices: async (ids) => {
      assert.deepEqual(ids, ["recipient"]);
      return [{ token: "local-device", platform: "android" }];
    },
    deleteDevices: async () =>
      assert.fail("Successful delivery cannot delete a token"),
    fetch: async (url, init) => {
      requests.push({ url, init });
      return url.endsWith("/token")
        ? {
            ok: true,
            json: async () => ({
              access_token: "local-access",
              expires_in: 3600,
            }),
          }
        : { ok: true };
    },
    log: { error: () => assert.fail("Mock provider must succeed") },
  });
  assert.deepEqual(await service.send(input), { sent: 1, removed: 0 });
  const sent = JSON.parse(requests[1].init.body).message;
  assert.deepEqual(sent.notification, {
    title: "Новое сообщение",
    body: "Откройте приложение, чтобы посмотреть подробности.",
  });
  assert.deepEqual(sent.data, {
    type: "ticket_comment_added",
    entityType: "ticket",
    entityId: sensitive.data.entityId,
  });
  for (const value of ["Иван", "Москва", "50000", "123456", "private-value"])
    assert.equal(requests[1].init.body.includes(value), false);
  assert.deepEqual(
    input,
    before,
    "The authenticated inbox and other channels retain the original content",
  );
  service.close();
});
