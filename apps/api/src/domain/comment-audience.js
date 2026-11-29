const STAFF = new Set(["admin", "manager", "worker"]);

export function resolveCommentAudience(actor, requested) {
  const audience =
    requested ?? (actor.role === "tenant" ? "client" : "internal");
  if (!["internal", "client"].includes(audience))
    throw Object.assign(new Error("Выберите, кому видно сообщение"), {
      status: 400,
    });
  if (audience === "internal" && !STAFF.has(actor.role))
    throw Object.assign(
      new Error("Внутренняя переписка доступна только сотрудникам"),
      { status: 403 },
    );
  return audience;
}

// This is an audience restriction, never an alternative to the ticket's ACL.
export function canReadCommentAudience(actor, comment) {
  return (
    (comment.audience ?? "client") === "client" ||
    Boolean(actor && STAFF.has(actor.role))
  );
}
