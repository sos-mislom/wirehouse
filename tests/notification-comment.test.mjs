import test from "node:test";
import assert from "node:assert/strict";
import { notificationCommentTarget } from "../apps/web/src/shared/notification-comment.ts";

const at = (minute) => `2026-11-28T12:${minute}:00.000Z`;
test("A truncated notification reveals its full comment, not a later reply with the same preview", () => {
  const prefix = "Проверка ".repeat(30).slice(0, 240);
  const comments = [
    { id: "future", content: prefix + "Следующая работа", createdAt: at("03") },
    { id: "target", content: prefix + "Нужная работа", createdAt: at("01") },
  ];
  assert.equal(
    notificationCommentTarget(comments, {
      message: prefix,
      createdAt: at("02"),
    }),
    "target",
  );
});
test("An older notification with repeated text stays attached to its own point in history", () => {
  assert.equal(
    notificationCommentTarget(
      [
        { id: "old", content: "Готово", createdAt: at("01") },
        { id: "new", content: "Готово", createdAt: at("03") },
      ],
      { message: "Готово", createdAt: at("02") },
    ),
    "old",
  );
});
test("A short preview never jumps to a different longer message", () => {
  assert.equal(
    notificationCommentTarget(
      [{ id: "other", content: "Готово завтра", createdAt: at("01") }],
      { message: "Готово" },
    ),
    null,
  );
});
test("Bare authenticated ticket targets open the latest reply; invalid event dates do not select a reply", () => {
  const comments = [
    { id: "new", content: "Новое", createdAt: at("03") },
    { id: "old", content: "Старое", createdAt: at("01") },
  ];
  assert.equal(notificationCommentTarget(comments, {}), "new");
  assert.equal(
    notificationCommentTarget(comments, { createdAt: "unknown" }),
    null,
  );
});
