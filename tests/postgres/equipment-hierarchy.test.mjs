import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
const write = ({ id, createdAt, createdBy, ...body }) => body;

test(
  "Real HTTP/PostgreSQL hierarchy preserves legacy equipment and contextual system/zone/PPR relationships",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id),
      { call, pg } = await startBusinessHttp(t, f);
    const building = f.db.data.buildings.find(
      (b) => b.propertyId === f.property.id && b.name === f.unit.building,
    );
    const outsider = f.db.data.users.find((u) => u.role === "worker");
    const invalidZone = await call(
      "/api/equipment-hierarchy/zones",
      f.manager,
      "POST",
      {
        propertyId: f.property.id,
        buildingId: f.db.data.buildings.find((b) => b.propertyId === f.other.id)
          ?.id,
        name: "Неверная зона",
      },
    );
    if (f.db.data.buildings.some((b) => b.propertyId === f.other.id))
      assert.equal(invalidZone.status, 400);
    const zone = await call(
      "/api/equipment-hierarchy/zones",
      f.manager,
      "POST",
      {
        propertyId: f.property.id,
        buildingId: building.id,
        name: "Технический двор",
      },
    );
    assert.equal(zone.status, 200, JSON.stringify(zone.body));
    const system = await call(
      "/api/equipment-hierarchy/systems",
      f.manager,
      "POST",
      {
        propertyId: f.property.id,
        zoneId: zone.body.item.id,
        name: "Наружное освещение",
      },
    );
    assert.equal(system.status, 200, JSON.stringify(system.body));
    const created = await call("/api/operations/equipment", f.manager, "POST", {
      propertyId: f.property.id,
      systemId: system.body.item.id,
      name: "Шкаф освещения",
      type: "Щит управления",
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const equipment = created.body.item;
    assert.equal(equipment.unitId, null);
    assert.equal(equipment.zoneId, zone.body.item.id);
    const visible = await call(
      `/api/equipment-hierarchy?propertyId=${f.property.id}`,
      f.worker,
    );
    assert.equal(visible.status, 200);
    assert.ok(visible.body.systems.some((s) => s.id === system.body.item.id));
    assert.equal((await call("/api/equipment-hierarchy", tenant)).status, 403);
    const wrong = await call("/api/operations/equipment", f.manager, "POST", {
      propertyId: f.other.id,
      systemId: system.body.item.id,
      name: "Чужая связь",
      type: "Щит",
    });
    assert.equal(wrong.status, 403);
    const legacy = await call("/api/operations/equipment", f.manager, "POST", {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "Вентилятор",
      type: "Вентиляция",
    });
    assert.equal(legacy.status, 201);
    assert.equal(legacy.body.item.systemId, null);
    const plan = await call("/api/operations/plans", f.manager, "POST", {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "Осмотр шкафа",
      equipmentId: equipment.id,
      nextDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      recurrence: "months",
      intervalCount: 1,
      checklist: ["Проверить автомат"],
    });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    const moved = await call(
      `/api/equipment-hierarchy/systems/${system.body.item.id}`,
      f.manager,
      "POST",
      { ...write(system.body.item), unitId: f.unit.id, zoneId: null },
    );
    assert.equal(moved.status, 409);
    const disabled = await call(
      `/api/equipment-hierarchy/zones/${zone.body.item.id}`,
      f.manager,
      "POST",
      { ...write(zone.body.item), active: false },
    );
    assert.equal(disabled.status, 409);
    const rename = await call(
      `/api/equipment-hierarchy/systems/${system.body.item.id}`,
      f.manager,
      "POST",
      { ...write(system.body.item), name: "Освещение территории" },
    );
    assert.equal(rename.status, 200, JSON.stringify(rename.body));
    const stale = await call(
      `/api/equipment-hierarchy/systems/${system.body.item.id}`,
      f.manager,
      "POST",
      { ...write(system.body.item), name: "Устаревшее изменение" },
    );
    assert.equal(stale.status, 409);
    const ops = await call("/api/operations", f.manager);
    assert.equal(ops.status, 200);
    assert.ok(
      ops.body.equipment
        .find((e) => e.id === equipment.id)
        .servedUnitIds.includes(f.unit.id),
    );
    const state = await pg.readState();
    assert.equal(
      state.equipment.find((e) => e.id === equipment.id).systemId,
      system.body.item.id,
    );
    assert.equal(
      state.maintenance_plans.find((p) => p.id === plan.body.item.id)
        .equipmentId,
      equipment.id,
    );
    assert.equal(
      state.engineering_systems.find((s) => s.id === system.body.item.id).name,
      "Освещение территории",
    );
    const audit = state.audit_log.findLast(
      (a) => a.entityId === system.body.item.id,
    );
    assert.equal(audit.changes.before.name, "Наружное освещение");
    assert.equal(audit.changes.after.name, "Освещение территории");
  },
);
