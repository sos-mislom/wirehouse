import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { postgresFixture } from "./helpers.mjs";
import { openDatabase } from "../../apps/api/src/persistence/database.js";
import { migrate } from "../../apps/api/src/persistence/migrate.js";
import {
  saveOperation,
  runMaintenance,
} from "../../apps/api/src/operations.js";
import { saveDispatch } from "../../apps/api/src/domain/dispatch.js";
import { maintenanceProgress } from "../../apps/api/src/domain/maintenance-progress.js";

test("PPR planning migration preserves prior columns and stores typed service/year/volume/norms across independent connections", async (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const plan = saveOperation(f.db, f.admin, "plans", null, {
    propertyId: f.property.id,
    unitId: f.unit.id,
    name: "График до обновления",
    recurrence: "months",
    intervalCount: 1,
    nextDate: "2030-01-31",
    checklist: ["Осмотреть"],
  });
  const pg = await postgresFixture(f.db.data);
  let first, second;
  t.after(async () => {
    await first?.close();
    await second?.close();
    await pg.cleanup();
  });
  const fields =
    "'plan_year','quantity','responsible_team_id','norm_hours','materials','qualification'";
  const baseline = (
    await pg.pool.query(
      `SELECT to_jsonb(p) - ARRAY[${fields}] AS value FROM warehouse.maintenance_plans p WHERE id=$1`,
      [plan.id],
    )
  ).rows[0].value;
  // Only this disposable database is restored to the schema18 column set.
  await pg.pool.query(
    "ALTER TABLE warehouse.maintenance_plans DROP COLUMN plan_year, DROP COLUMN quantity, DROP COLUMN responsible_team_id, DROP COLUMN norm_hours, DROP COLUMN materials, DROP COLUMN qualification; DELETE FROM warehouse.schema_migrations WHERE name='019-maintenance-planning.sql'",
  );
  assert.equal((await migrate(pg.pool)).status, "migrated");
  const restored = (
    await pg.pool.query(
      `SELECT to_jsonb(p) - ARRAY[${fields}] AS value, plan_year,quantity,norm_hours FROM warehouse.maintenance_plans p WHERE id=$1`,
      [plan.id],
    )
  ).rows[0];
  assert.deepEqual(restored.value, baseline);
  assert.equal(restored.plan_year, 2030);
  assert.equal(Number(restored.quantity), 1);
  assert.equal(Number(restored.norm_hours), 0);
  first = await openDatabase({ databaseUrl: pg.url });
  let service, created, annual;
  await first.requestScope({ source: "POST /api/operations/plans" }, () => {
    first.setAuditActor(f.admin);
    service = saveDispatch(first, f.admin, "teams", null, {
      propertyId: f.property.id,
      name: "Инженерная служба",
      memberIds: [f.worker.id],
      active: true,
      updatedAt: null,
    });
    created = saveOperation(first, f.admin, "plans", null, {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "График после обновления",
      responsibleId: f.worker.id,
      responsibleTeamId: service.id,
      planYear: 2030,
      quantity: 2.5,
      normHours: 1.25,
      materials: "Фильтр",
      qualification: "Техник",
      recurrence: "months",
      intervalCount: 1,
      nextDate: "2030-02-28",
      endDate: "2030-02-28",
      checklist: ["Осмотреть"],
    });
    runMaintenance(first, "2030-02-28");
    annual = saveOperation(first, f.admin, "plans", null, {
      propertyId: f.property.id,
      unitId: f.unit.id,
      name: "Новый годовой график",
      recurrence: "months",
      intervalCount: 1,
      nextDate: "2031-01-31",
      planYear: 2031,
      checklist: ["Осмотреть"],
    });
  });
  second = await openDatabase({ databaseUrl: pg.url });
  await second.requestScope({ readOnly: true }, () => {
    const saved = second.getById("maintenance_plans", created.id);
    assert.deepEqual(
      [
        saved.planYear,
        saved.quantity,
        saved.responsibleTeamId,
        saved.normHours,
        saved.materials,
        saved.qualification,
      ],
      [2030, 2.5, service.id, 1.25, "Фильтр", "Техник"],
    );
    const report = maintenanceProgress(second, f.manager, {
      teamId: service.id,
      from: "2030-02-01",
      to: "2030-02-28",
    });
    assert.equal(report.summary.planned, 1);
    assert.equal(report.items[0].planId, created.id);
    assert.equal(report.items[0].assignedToName, f.worker.full_name);
    assert.equal(
      second.getById("maintenance_plans", annual.id).endDate,
      "2031-12-31",
    );
    assert.equal(second.getById("maintenance_plans", plan.id).endDate, null);
  });
  for (const query of ["quantity=0", "norm_hours=-1", "plan_year=10000"])
    await assert.rejects(
      pg.pool.query(
        `UPDATE warehouse.maintenance_plans SET ${query} WHERE id=$1`,
        [created.id],
      ),
      (e) => e.code === "23514",
    );
  await assert.rejects(
    pg.pool.query(
      "UPDATE warehouse.maintenance_plans SET responsible_team_id='foreign-nonexistent' WHERE id=$1",
      [created.id],
    ),
    (e) => e.code === "23503",
  );
});
