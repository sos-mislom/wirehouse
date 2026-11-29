import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import {
  ensureTicketTypes,
  resolveNewTicketType,
  saveTicketType,
  defaultSlaPolicy,
} from "../apps/api/src/domain/ticket-catalog.js";

function setup(t) {
  const f = fixture();
  t.after(f.cleanup);
  ensureTicketTypes(f.db, f.property.id);
  const type = f.db.data.ticket_types.find(
    (row) =>
      row.propertyId === f.property.id && row.baseCategory === "electrical",
  );
  const { id, version, createdAt, ...body } = structuredClone(type);
  return { ...f, type, body };
}
test("Default type resolution preserves legacy category keys and applies required fields even when type ID is omitted", (t) => {
  const f = setup(t);
  assert.equal(f.db.data.ticket_types.length, 14);
  const updated = saveTicketType(f.db, f.manager, f.type.id, {
    ...f.body,
    paid: true,
    requiredFields: ["description", "equipmentId"],
    sla: {
      ...defaultSlaPolicy(),
      reactionMinutes: { urgent: 5, high: 10, medium: 30, low: 60 },
    },
  });
  const payload = {
    unitId: f.unit.id,
    category: "electrical",
    description: "Проверка",
  };
  assert.throws(
    () => resolveNewTicketType(f.db, payload),
    (error) => error.code === "TICKET_REQUIRED_FIELD",
  );
  const resolved = resolveNewTicketType(f.db, {
    ...payload,
    equipmentId: "fixture-equipment",
  });
  assert.equal(resolved.snapshot.paid, true);
  assert.equal(resolved.typeId, updated.id);
  assert.equal(resolved.snapshot.sla.reactionMinutes.medium, 30);
  assert.throws(
    () =>
      resolveNewTicketType(f.db, {
        ...payload,
        ticketTypeId: f.db.data.ticket_types.find(
          (row) => row.baseCategory === "cleaning",
        ).id,
      }),
    (error) => error.code === "TICKET_TYPE_UNAVAILABLE",
  );
});
test("Typed custom values accept zero and false, reject unknown/core keys and retain historical snapshots after catalog edits", (t) => {
  const f = setup(t),
    updated = saveTicketType(f.db, f.manager, f.type.id, {
      ...f.body,
      fields: [
        {
          key: "voltage",
          title: "Напряжение",
          type: "number",
          required: true,
          min: 0,
          max: 400,
        },
        {
          key: "access_ready",
          title: "Доступ подготовлен",
          type: "boolean",
          required: true,
        },
      ],
    });
  const payload = {
    unitId: f.unit.id,
    category: "electrical",
    description: "Проверка",
    customFields: { voltage: 0, access_ready: false },
  };
  const old = resolveNewTicketType(f.db, payload);
  assert.deepEqual(old.customFields, { voltage: 0, access_ready: false });
  assert.throws(
    () =>
      resolveNewTicketType(f.db, {
        ...payload,
        customFields: { ...payload.customFields, amount: 900 },
      }),
    (error) => error.code === "CUSTOM_FIELD_UNKNOWN",
  );
  assert.throws(
    () =>
      resolveNewTicketType(f.db, {
        ...payload,
        customFields: { voltage: "220", access_ready: false },
      }),
    (error) => error.code === "CUSTOM_FIELD_INVALID",
  );
  const { id, version, createdAt, ...edit } = updated;
  saveTicketType(f.db, f.manager, id, { ...edit, title: "Электрические сети" });
  assert.equal(old.snapshot.title, "Электрика");
  assert.equal(old.snapshot.version, updated.version);
  assert.throws(() =>
    saveTicketType(f.db, f.manager, id, {
      ...edit,
      updatedAt: f.db.data.ticket_types.find((row) => row.id === id).updatedAt,
      fields: [{ key:updated.fields[0].key,title:updated.fields[0].title,required:updated.fields[0].required,type: "text", maxLength: 30 }],
    }),
    error=>error.code==="FIELD_TYPE_IMMUTABLE"
  );
});
test("Catalog updates are property-scoped, optimistic and atomic; default transfer is explicit", (t) => {
  const f = setup(t),
    before = structuredClone(f.db.data);
  assert.throws(
    () =>
      saveTicketType(f.db, f.worker, f.type.id, {
        ...f.body,
        title: "Чужая настройка",
      }),
    (error) => error.status === 403,
  );
  assert.deepEqual(f.db.data, before);
  assert.throws(
    () =>
      saveTicketType(f.db, f.manager, f.type.id, {
        ...f.body,
        updatedAt: "2020-01-01T00:00:00Z",
      }),
    (error) => error.status === 409,
  );
  assert.deepEqual(f.db.data, before);
  assert.throws(
    () =>
      saveTicketType(f.db, f.manager, f.type.id, {
        ...f.body,
        isDefault: false,
      }),
    (error) => error.code === "DEFAULT_TYPE_REQUIRED",
  );
  const custom = saveTicketType(f.db, f.manager, null, {
    ...f.body,
    title: "Авария электропитания",
    updatedAt: null,
  });
  assert.notEqual(custom.id, f.type.id);
  assert.equal(
    f.db.data.ticket_types.filter(
      (row) =>
        row.propertyId === f.property.id &&
        row.baseCategory === "electrical" &&
        row.isDefault,
    ).length,
    1,
  );
  assert.equal(
    resolveNewTicketType(f.db, {
      unitId: f.unit.id,
      category: "electrical",
      description: "Проверка",
    }).typeId,
    custom.id,
  );
});
