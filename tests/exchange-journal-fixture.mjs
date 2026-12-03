export function journalFixtureRows() {
  const createdAt = new Date(Date.now() - 3_720_000).toISOString(),
    updatedAt = new Date(Date.parse(createdAt) + 77_000).toISOString();
  const base = {
    sourceName: "Аренда",
    sourceId: "source-a",
    direction: "outbox",
    kind: "readings",
    error: null,
    result: null,
    attempts: 1,
    createdAt,
    updatedAt,
    nextAttemptAt: null,
  };
  const failed = {
    ...base,
    status: "failed",
    error: "NATIVE_PERIOD_ALREADY_RECORDED",
  };
  return [
    ...Array.from({ length: 31 }, (_, i) => ({
      ...failed,
      id: "error-" + i,
      messageId: "Осмотр-" + i,
    })),
    {
      ...base,
      id: "pending-1",
      messageId: "Ожидает подтверждения",
      status: "pending",
      attempts: 0,
    },
    { ...base, id: "applied-1", messageId: "Учтено", status: "applied" },
    { ...failed, id: "in-1", direction: "inbox", messageId: "Осмотр-входящий" },
    {
      ...failed,
      id: "other-1",
      sourceId: "source-b",
      messageId: "Осмотр-другая-база",
    },
    {
      ...failed,
      id: "error-private",
      messageId: "Без категории",
      error: "Bearer private-fixture-secret",
    },
  ];
}
