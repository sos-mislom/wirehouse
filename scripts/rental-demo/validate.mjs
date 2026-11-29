import assert from "node:assert/strict";
import { uuidV5 } from "./identity.mjs";

const ACTIVE = new Set(["active", "signed", "prolongation"]);
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DISPLAY = new Set([
  "name",
  "fullName",
  "title",
  "number",
  "contractNumber",
  "serialNumber",
  "fileName",
  "address",
  "description",
  "content",
  "reviewReason",
  "reference",
]);
const FOREIGN_KEYS = {
  propertyId: "properties",
  buildingId: "buildings",
  entranceId: "entrances",
  floorId: "floors",
  organizationId: "organizations",
  contactPersonId: "people",
  tenantId: "tenants",
  leaseId: "leases",
  sourceId: "accountingSources",
  accountId: "accounts",
  ticketId: "tickets",
  assignedTo: "people",
  reviewerId: "people",
  responsibleId: "people",
  createdBy: "people",
  authorId: "people",
  submittedBy: "people",
  teamId: "teams",
  equipmentId: "equipment",
  planId: "maintenancePlans",
  meterId: "meters",
  periodId: "readingPeriods",
  estimateId: "estimates",
  contractorId: "contractors",
  invoiceId: "invoices",
  unitId: "units",
};
const documentKinds = {
  properties: "properties",
  buildings: "buildings",
  units: "units",
  equipment: "equipment",
  leases: "leases",
  personal_accounts: "accounts",
  tickets: "tickets",
  meters: "meters",
};
function unique(rows, key, label) {
  const values = rows.map(key);
  assert.equal(new Set(values).size, values.length, `Duplicate ${label}`);
}
function walk(value, visit, route = "") {
  if (Array.isArray(value))
    value.forEach((v, i) => walk(v, visit, `${route}[${i}]`));
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      visit(key, item, `${route}.${key}`);
      walk(item, visit, `${route}.${key}`);
    }
}
export function validateRentalDataset(data) {
  assert.equal(data.executionPolicy.kind, "offline_blueprint");
  for (const field of [
    "nativeWrites",
    "productionWrites",
    "pushDelivery",
    "outboundContactDelivery",
    "credentialsIncluded",
    "nativeMappingVerified",
  ])
    assert.equal(
      data.executionPolicy[field],
      false,
      `Blueprint must not authorize ${field}`,
    );
  assert.equal(data.executionPolicy.nativeConfigurationMetadataRequired, true);
  const entries = Object.entries(data.records),
    all = entries.flatMap(([, rows]) => rows);
  const tables = Object.fromEntries(
    entries.map(([kind, rows]) => [kind, new Map(rows.map((r) => [r.id, r]))]),
  );
  unique(all, (row) => row.id, "global identity");
  for (const [kind, rows] of entries) {
    unique(rows, (row) => row.key, `${kind} key`);
    for (const row of rows) {
      assert.match(row.id, UUID);
      assert.equal(
        row.id,
        uuidV5(data.namespace, `${kind}/${row.key}`),
        `Identity must belong to dataset namespace: ${kind}/${row.key}`,
      );
      for (const [field, table] of Object.entries(FOREIGN_KEYS))
        if (row[field] !== null && row[field] !== undefined)
          assert.ok(
            tables[table]?.has(row[field]),
            `Dangling ${kind}/${row.key}.${field}`,
          );
      walk(row, (key, value, route) => {
        if (DISPLAY.has(key) && typeof value === "string")
          assert.doesNotMatch(
            value,
            /\bTEST\b|\bDEMO\b|ТЕСТ|ДЕМО/iu,
            `Technical marker in display ${kind}/${row.key}${route}`,
          );
        if ((key.endsWith("Minor") || key.endsWith("Milli")) && value !== null)
          assert.ok(
            Number.isSafeInteger(value),
            `Integer arithmetic required ${kind}/${row.key}${route}`,
          );
        if (key === "externalDelivery") assert.equal(value, false);
        if (
          /^(password|passwordHash|password_hash|token|apiKey|privateKey)$/.test(
            key,
          )
        )
          assert.equal(
            value,
            null,
            `Credentials must not enter a dataset: ${route}`,
          );
      });
    }
  }
  const required = (kind, id) => {
    const row = tables[kind]?.get(id);
    assert.ok(row, `${kind}/${id} required`);
    return row;
  };
  for (const person of data.records.people) {
    assert.match(person.phone, /^\+120255501\d{2}$/);
    assert.match(person.email, /^[^@\s]+@rental\.example\.invalid$/);
    for (const propertyId of person.propertyIds)
      required("properties", propertyId);
  }
  unique(data.records.people, (r) => r.phone, "person phone");
  unique(data.records.people, (r) => r.email, "person email");
  for (const assignment of data.records.assignments) {
    const person = required("people", assignment.personId);
    const scopeTable = {
      property: "properties",
      unit: "units",
      lease: "leases",
      account: "accounts",
    }[assignment.scopeType];
    assert.ok(scopeTable, "Unknown assignment scope");
    const scope = required(scopeTable, assignment.scopeId);
    assert.notEqual(person.role, "admin", "Admin access comes from its role");
    assert.equal(
      person.role,
      ["owner", "tenant"].includes(assignment.businessRole)
        ? "tenant"
        : assignment.businessRole,
    );
    assert.ok(
      !assignment.validTo || assignment.validTo >= assignment.validFrom,
    );
    if (assignment.businessRole === "tenant") {
      assert.ok(
        ["lease", "account"].includes(assignment.scopeType),
        "Tenant assignment needs a lease or account",
      );
      const lease =
        assignment.scopeType === "lease"
          ? scope
          : required("leases", scope.leaseId);
      assert.equal(
        required("tenants", lease.tenantId).contactPersonId,
        person.id,
        "Tenant cannot receive another tenant's lease",
      );
    }
    if (["worker", "manager"].includes(assignment.businessRole))
      assert.ok(
        person.propertyIds.includes(assignment.scopeId),
        "Staff scope must match assigned property",
      );
    if (
      ["owner", "tenant"].includes(assignment.businessRole) &&
      assignment.permissions.some((p) =>
        ["finance.read", "work.approve"].includes(p),
      )
    )
      assert.ok(
        ["lease", "account"].includes(assignment.scopeType),
        "Owner property access cannot disclose tenant finances",
      );
  }
  unique(
    [
      ...data.records.organizations,
      ...data.records.tenants,
      ...data.records.contractors,
    ],
    (r) => r.inn,
    "synthetic INN",
  );
  for (const row of [
    ...data.records.organizations,
    ...data.records.tenants,
    ...data.records.contractors,
  ]) {
    assert.match(row.inn, /^\d{10}$/);
    const weights = [2, 4, 10, 3, 5, 9, 4, 6, 8];
    assert.equal(
      Number(row.inn[9]),
      (weights.reduce(
        (sum, weight, i) => sum + weight * Number(row.inn[i]),
        0,
      ) %
        11) %
        10,
      "Synthetic INN checksum",
    );
  }
  for (const property of data.records.properties) {
    const units = data.records.units.filter(
      (u) => u.propertyId === property.id,
    );
    assert.equal(
      units.reduce((sum, u) => sum + u.area, 0),
      property.rentableArea,
      "Rentable area must match unit areas",
    );
    assert.ok(property.totalArea >= property.rentableArea);
  }
  for (const unit of data.records.units) {
    const building = required("buildings", unit.buildingId),
      entrance = required("entrances", unit.entranceId),
      floor = required("floors", unit.floorId);
    assert.equal(building.propertyId, unit.propertyId);
    assert.equal(entrance.buildingId, building.id);
    assert.equal(floor.entranceId, entrance.id);
    assert.equal(floor.number, unit.floor);
    const active = data.records.leases.filter(
      (l) => l.unitId === unit.id && ACTIVE.has(l.stage),
    );
    assert.equal(
      unit.status === "occupied",
      active.length > 0,
      "Occupancy must come from active leases",
    );
    for (let i = 0; i < active.length; i++)
      for (let j = i + 1; j < active.length; j++)
        assert.ok(
          active[i].endDate < active[j].startDate ||
            active[j].endDate < active[i].startDate,
          "Active lease intervals overlap",
        );
  }
  for (const lease of data.records.leases) {
    assert.ok(lease.startDate <= lease.endDate);
    assert.equal(required("units", lease.unitId).propertyId, lease.propertyId);
  }
  unique(data.records.leases, (l) => l.contractNumber, "contract number");
  for (const account of data.records.accounts) {
    const lease = required("leases", account.leaseId);
    assert.equal(lease.accountingMaster, "one_c");
    assert.equal(
      required("accountingSources", account.sourceId).organizationId,
      lease.organizationId,
      "Native accounting sources must not mix organizations",
    );
    assert.ok(account.validFrom >= lease.startDate);
    if (account.validTo) assert.ok(account.validTo <= lease.endDate);
    assert.equal(account.status === "closed", lease.stage === "terminated");
  }
  unique(
    data.records.statements,
    (r) => `${r.accountId}/${r.period}`,
    "account statement month",
  );
  for (const statement of data.records.statements) {
    const account = required("accounts", statement.accountId);
    assert.equal(statement.leaseId, account.leaseId);
    assert.equal(statement.sourceId, account.sourceId);
    assert.equal(
      statement.openingMinor + statement.chargedMinor - statement.paidMinor,
      statement.closingMinor,
      "Statement balance mismatch",
    );
    assert.equal(
      statement.lines.reduce((sum, line) => sum + line.amountMinor, 0),
      statement.chargedMinor,
      "Statement charge lines mismatch",
    );
    unique(
      statement.lines,
      (line) => line.externalId,
      "statement charge identity",
    );
    assert.ok(
      statement.asOf.slice(0, 10) <= data.asOf,
      "No future extraction evidence",
    );
    assert.equal(statement.nativeEvidenceRequired, true);
  }
  for (const account of data.records.accounts) {
    const statements = data.records.statements
      .filter((s) => s.accountId === account.id)
      .sort((a, b) => a.period.localeCompare(b.period));
    for (let i = 1; i < statements.length; i++)
      assert.equal(
        statements[i].openingMinor,
        statements[i - 1].closingMinor,
        "Opening must carry previous closing",
      );
  }
  for (const invoice of data.records.invoices) {
    const lease = required("leases", invoice.leaseId);
    assert.equal(
      lease.accountingMaster,
      "local",
      "1C master invoices cannot be silently calculated in CRM",
    );
    assert.equal(invoice.totalMinor, invoice.rentMinor + invoice.variableMinor);
    assert.equal(invoice.unitId, lease.unitId);
    assert.equal(invoice.tenantId, lease.tenantId);
    assert.equal(
      data.records.accounts.some((a) => a.leaseId === lease.id),
      false,
    );
    assert.ok(
      data.records.payments
        .filter((p) => p.invoiceId === invoice.id)
        .reduce((sum, p) => sum + p.amountMinor, 0) <= invoice.totalMinor,
      "Manual payment exceeds balance",
    );
  }
  const photos = new Map(data.photoAssets.map((x) => [x.key, x]));
  unique(
    data.records.readings,
    (r) => `${r.meterId}/${r.periodId}`,
    "meter submission month",
  );
  for (const meter of data.records.meters) {
    if (meter.unitId)
      assert.equal(
        required("units", meter.unitId).propertyId,
        meter.propertyId,
      );
    if (meter.accountId)
      assert.equal(
        required("leases", required("accounts", meter.accountId).leaseId)
          .unitId,
        meter.unitId,
      );
    const readings = data.records.readings
      .filter((r) => r.meterId === meter.id)
      .sort((a, b) =>
        required("readingPeriods", a.periodId).startsOn.localeCompare(
          required("readingPeriods", b.periodId).startsOn,
        ),
      );
    if (!meter.active) assert.equal(readings.length, 0);
    let previous = meter.initialValueMilli;
    for (const reading of readings) {
      const period = required("readingPeriods", reading.periodId);
      assert.equal(period.propertyId, meter.propertyId);
      assert.equal(reading.accountId, meter.accountId);
      assert.equal(
        reading.previousMilli,
        previous,
        "Reading baseline must use last accepted value",
      );
      assert.ok(
        reading.valueMilli >= reading.previousMilli,
        "Meter reading cannot move backwards",
      );
      if (period.photoRequired) {
        const photo = photos.get(reading.photoAssetKey);
        assert.ok(photo, "Required photograph must exist");
        assert.equal(
          photo.valueMilli,
          reading.valueMilli,
          "Real photograph must show the actual reading value",
        );
      }
      if (reading.status === "accepted") previous = reading.valueMilli;
      if (reading.status === "rejected")
        assert.ok(reading.reviewReason?.trim());
    }
  }
  for (const team of data.records.teams)
    for (const member of team.memberIds) {
      const person = required("people", member);
      assert.equal(person.role, "worker");
      assert.ok(person.propertyIds.includes(team.propertyId));
    }
  for (const ticket of data.records.tickets) {
    const lease = required("leases", ticket.leaseId);
    assert.equal(ticket.unitId, lease.unitId);
    assert.equal(ticket.tenantId, lease.tenantId);
    assert.equal(ticket.propertyId, lease.propertyId);
    const reviewer = required("people", ticket.reviewerId);
    assert.equal(reviewer.role, "manager");
    assert.ok(reviewer.propertyIds.includes(ticket.propertyId));
    if (ticket.assignedTo) {
      const worker = required("people", ticket.assignedTo);
      assert.equal(worker.role, "worker");
      assert.ok(worker.propertyIds.includes(ticket.propertyId));
      assert.notEqual(worker.id, reviewer.id);
    }
    const account = required("accounts", ticket.accountId);
    assert.equal(account.leaseId, ticket.leaseId);
    assert.equal(account.status, "active");
    assert.equal(ticket.paid, ticket.amountMinor > 0);
    if (ticket.paid && !["new", "rejected"].includes(ticket.status))
      assert.equal(ticket.approvedVersion, ticket.termsVersion);
    if (ticket.planId) {
      const plan = required("maintenancePlans", ticket.planId);
      assert.equal(plan.propertyId, ticket.propertyId);
      assert.equal(plan.unitId, ticket.unitId);
    }
    assert.equal(ticket.historyMode, "create_through_authorized_transitions");
    assert.equal(ticket.preparedAcceptanceClaimed, false);
    if (ticket.requireBeforePhoto || ticket.requireAfterPhoto)
      assert.ok(
        ["new", "accepted"].includes(ticket.status),
        "Advanced fixture cannot invent required work photographs",
      );
  }
  for (const estimate of data.records.estimates) {
    const ticket = required("tickets", estimate.ticketId);
    assert.equal(estimate.totalMinor, ticket.amountMinor);
    assert.equal(estimate.netMinor + estimate.vatMinor, estimate.totalMinor);
    assert.equal(
      estimate.lines.reduce((sum, l) => sum + l.totalMinor, 0),
      estimate.totalMinor,
    );
    if (estimate.targetStatus === "acted")
      assert.equal(ticket.status, "closed");
  }
  for (const act of data.records.serviceActs) {
    const estimate = required("estimates", act.estimateId);
    assert.equal(estimate.targetStatus, "acted");
    assert.equal(act.totalMinor, estimate.totalMinor);
    assert.equal(act.ticketId, estimate.ticketId);
    assert.equal(act.deliverOnlyAfterActualAcceptance, true);
    assert.equal(act.nativePosting, "not_requested");
  }
  for (const document of data.records.documents) {
    const entity = required(
      documentKinds[document.entityType],
      document.entityId,
    );
    const propertyId =
      entity.propertyId ?? required("leases", entity.leaseId).propertyId;
    assert.equal(document.propertyId, propertyId);
    assert.match(document.sourceAssetKey, /^[a-z-]+\.(pdf|docx)$/);
    assert.equal(document.formType, "blank");
    assert.equal(document.signed, false);
    assert.equal(document.nativeDocumentClaimed, false);
  }
  return {
    valid: true,
    runtimePassClaimed: false,
    nativePassClaimed: false,
    counts: Object.fromEntries(
      entries.map(([kind, rows]) => [kind, rows.length]),
    ),
    totalRecords: all.length,
    occupiedUnits: data.records.units.filter((u) => u.status === "occupied")
      .length,
    paidTickets: data.records.tickets.filter((t) => t.paid).length,
    issuedMaintenanceTickets: data.records.tickets.filter((t) => t.planId)
      .length,
    readingStatuses: Object.fromEntries(
      ["accepted", "pending", "rejected"].map((status) => [
        status,
        data.records.readings.filter((r) => r.status === status).length,
      ]),
    ),
  };
}
