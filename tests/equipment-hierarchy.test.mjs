import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import {
  saveHierarchy,
  equipmentHierarchy,
  equipmentCoversUnit,
} from "../apps/api/src/domain/equipment-hierarchy.js";
import {
  saveOperation,
  validateTicketLinks,
  getOperations,
} from "../apps/api/src/operations.js";
import { assertBusinessReferences } from "../apps/api/src/domain/integrity.js";
const write = ({ id, createdAt, createdBy, ...body }) => body;

test(
  "Property→building zone→engineering system→equipment is linked, current-scoped and usable in PPR",
  { timeout: 10000 },
  () => {
    const f = fixture();
    try {
      const building = f.db.data.buildings.find(
        (b) => b.propertyId === f.property.id && b.name === f.unit.building,
      );
      const zone = saveHierarchy(f.db, f.manager, "zones", null, {
        propertyId: f.property.id,
        buildingId: building.id,
        name: "Технический двор",
      });
      const system = saveHierarchy(f.db, f.manager, "systems", null, {
        propertyId: f.property.id,
        zoneId: zone.id,
        name: "Наружное освещение",
      });
      const equipment = saveOperation(f.db, f.manager, "equipment", null, {
        propertyId: f.property.id,
        systemId: system.id,
        type: "Щит управления",
        name: "Шкаф освещения",
      });
      assert.equal(equipment.unitId, null);
      assert.equal(equipment.zoneId, zone.id);
      assert.equal(equipment.systemId, system.id);
      assert.equal(
        equipmentCoversUnit(f.db, equipment, f.db.getById("units", f.unit.id)),
        true,
      );
      assert.equal(
        equipmentCoversUnit(
          f.db,
          equipment,
          f.db.getById("units", f.otherUnit.id),
        ),
        false,
      );
      assert.doesNotThrow(() =>
        validateTicketLinks(f.db, f.manager, {
          unitId: f.unit.id,
          equipmentId: equipment.id,
        }),
      );
      const plan = saveOperation(f.db, f.manager, "plans", null, {
        propertyId: f.property.id,
        unitId: f.unit.id,
        name: "Осмотр шкафа",
        equipmentId: equipment.id,
        nextDate: new Date().toISOString().slice(0, 10),
        recurrence: "months",
        intervalCount: 1,
        checklist: ["Проверить автомат"],
      });
      assert.equal(plan.equipmentId, equipment.id);
      assert.throws(
        () =>
          saveHierarchy(f.db, f.manager, "systems", system.id, {
            propertyId: f.property.id,
            unitId: f.unit.id,
            name: system.name,
            updatedAt: system.updatedAt,
          }),
        (e) => e.status === 409,
      );
      assert.throws(
        () =>
          saveOperation(f.db, f.manager, "equipment", equipment.id, {
            ...equipment,
            systemId: null,
            zoneId: null,
            unitId: f.unit.id,
          }),
        /связано с заявками или ППР/,
      );
      assert.throws(
        () =>
          saveHierarchy(f.db, f.manager, "zones", zone.id, {
            ...write(zone),
            active: false,
          }),
        (e) => e.status === 409,
      );
      assertBusinessReferences(f.db.data);
      const visible = getOperations(f.db, f.manager).equipment.find(
        (e) => e.id === equipment.id,
      );
      assert.ok(visible.servedUnitIds.includes(f.unit.id));
    } finally {
      f.cleanup();
    }
  },
);
test("Unit-only scope hides general zones, legacy equipment remains valid, and audit preserves before-image", () => {
  const f = fixture();
  try {
    const legacy = saveOperation(f.db, f.manager, "equipment", null, {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "Вентилятор",
      type: "Вентиляция",
    });
    assert.equal(legacy.systemId, null);
    assert.equal(legacy.zoneId, null);
    const zone = saveHierarchy(f.db, f.manager, "zones", null, {
        propertyId: f.property.id,
        name: "Общая территория",
      }),
      system = saveHierarchy(f.db, f.manager, "systems", null, {
        propertyId: f.property.id,
        unitId: f.unit.id,
        name: "Вентиляция",
      });
    const updated = saveHierarchy(f.db, f.manager, "systems", system.id, {
      ...write(system),
      name: "Приточная вентиляция",
    });
    const audit = f.db.data.audit_log.findLast((a) => a.entityId === system.id);
    assert.equal(audit.changes.before.name, "Вентиляция");
    assert.equal(audit.changes.after.name, "Приточная вентиляция");
    f.db.data.user_assignments = f.db.data.user_assignments.filter(
      (a) => a.userId !== f.worker.id,
    );
    f.db.data.user_assignments.push({
      id: crypto.randomUUID(),
      userId: f.worker.id,
      businessRole: "worker",
      scopeType: "unit",
      scopeId: f.unit.id,
      permissions: ["workspace.read", "equipment.write"],
      validFrom: "2020-01-01",
      validTo: null,
      revokedAt: null,
    });
    const view = equipmentHierarchy(f.db, f.worker, f.property.id);
    assert.equal(view.zones.length, 0);
    assert.deepEqual(
      view.systems.map((s) => s.id),
      [system.id],
    );
    assert.throws(
      () =>
        saveHierarchy(f.db, f.worker, "zones", null, {
          propertyId: f.property.id,
          name: "Не разрешено",
        }),
      (e) => e.status === 403,
    );
    assert.throws(
      () =>
        saveHierarchy(f.db, f.manager, "systems", null, {
          propertyId: f.property.id,
          zoneId: zone.id,
          unitId: f.unit.id,
          name: "Оба места",
        }),
      (e) => e.status === 400,
    );
    assert.equal(updated.name, "Приточная вентиляция");
  } finally {
    f.cleanup();
  }
});
