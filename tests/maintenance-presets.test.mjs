import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import { getOperations, runMaintenance, saveOperation } from "../apps/api/src/operations.js";
import { operationSchemas } from "../packages/contracts/src/requests.ts";
import { operationFormDto } from "../apps/web/src/api/operation-form.ts";
import { maintenancePresets, draftFromPreset } from "../apps/web/src/features/operations/maintenance-presets.ts";

test("Warehouse maintenance presets save paused and generate each approved task once", t => {
  const f = fixture();
  t.after(f.cleanup);
  const day = new Date().toISOString().slice(0, 10);
  const save = draft => saveOperation(f.db, f.manager, "plans", draft.id ?? null,
    operationSchemas.plans.parse(operationFormDto("plans", draft)));
  const plans = maintenancePresets.map(preset => {
    const plan = save({
      ...draftFromPreset(preset, day),
      propertyId: f.property.id,
      unitId: f.unit.id,
      responsibleId: f.worker.id,
    });
    assert.equal(plan.active, false);
    assert.deepEqual(plan.checklist, preset.checklist);
    assert.equal(plan.instructions, preset.instructions);
    return plan;
  });
  const ids = new Set(plans.map(p => p.id));
  const issued = () => f.db.data.tickets.filter(t => ids.has(t.maintenance_plan_id));
  runMaintenance(f.db);
  assert.equal(issued().length, 0);
  for (const plan of plans) save({ ...plan, active: true, confirmScheduleChange: true });
  runMaintenance(f.db);
  runMaintenance(f.db);
  assert.equal(issued().length, plans.length);
  for (const plan of getOperations(f.db, f.manager).plans.filter(p => ids.has(p.id))) {
    assert.equal(issued().filter(t => t.maintenance_plan_id === plan.id).length, 1);
    save({ ...plan, active: false, confirmScheduleChange: true });
  }
  runMaintenance(f.db);
  assert.equal(issued().length, plans.length);
});
