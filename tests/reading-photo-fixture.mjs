import crypto from "node:crypto";
import { fixture } from "./fixtures.mjs";
import { saveSource, saveAccount } from "../apps/api/src/domain/accounting.js";
import { saveOperation } from "../apps/api/src/operations.js";
import { saveReadingPeriod } from "../apps/api/src/domain/readings.js";

export function readingFixture() {
  const f = fixture(),
    day = new Date().toISOString().slice(0, 10);
  const source = saveSource(f.db, f.admin, null, {
    name: "Учёт аренды",
    environment: "test",
    active: true,
  });
  const account = saveAccount(f.db, null, {
    sourceId: source.id,
    leaseId: f.lease.id,
    externalId: crypto.randomUUID(),
    number: "0001",
    status: "active",
    validFrom: f.lease.start_date,
    validTo: null,
  });
  const meter = saveOperation(f.db, f.manager, "meters", null, {
    propertyId: f.property.id,
    unitId: f.unit.id,
    name: "Холодная вода",
    resource: "water",
    serialNumber: "39125",
    scope: "individual",
    tariff: 10,
    initialValue: 100,
    active: true,
    responsibleId: f.worker.id,
  });
  const period = saveReadingPeriod(f.db, f.manager, {
    propertyId: f.property.id,
    name: "Показания",
    startsOn: day.slice(0, 7) + "-01",
    endsOn: day,
    photoRequired: true,
    thresholdPercent: 50,
  });
  const content = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
  const body = {
    meterId: meter.id,
    periodId: period.id,
    accountId: account.id,
    value: 120,
    photo: {
      fileName: "water.jpg",
      mimeType: "image/jpeg",
      contentBase64: content.toString("base64"),
      capturedAt: null,
      captureLocalTime: "2026-11-29T11:23:00",
    },
  };
  return {
    ...f,
    source,
    account,
    meter,
    period,
    content,
    body,
    actor: f.db.getTenantPortalUser(f.tenant.id),
  };
}
