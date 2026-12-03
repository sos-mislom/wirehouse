import crypto from "node:crypto";
import { Readable } from "node:stream";
import { contentHash } from "./identity.mjs";
import { resolveImportedIdentities } from "./crm-identity.mjs";
import { saveOperation, updateUser } from "../../apps/api/src/operations.js";
import { saveAssignment } from "../../apps/api/src/domain/context-access.js";
import { saveDispatch } from "../../apps/api/src/domain/dispatch.js";
import { saveReadingPeriod } from "../../apps/api/src/domain/readings.js";
import { saveEstimate } from "../../apps/api/src/domain/estimates.js";
import { createContextAccessRoutes } from "../../apps/api/src/routes/context-access.js";
import { createPlatformRoutes } from "../../apps/api/src/routes/platform.js";

async function ordinaryRoute(factory, db, actor, route, body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]);
  request.method = "POST";
  request.url = route;
  request.headers = { "content-type": "application/json" };
  let status = 200,
    result;
  const handler = factory({
    db,
    requireAuth: () => actor,
    ok: (_response, value) => {
      result = value;
    },
    json: (_response, code, value) => {
      status = code;
      result = value;
    },
  });
  if (
    !(await handler(request, {}, new URL(route, "http://localhost"))) ||
    status >= 400 ||
    !result?.item
  )
    throw Object.assign(
      new Error(
        `FIXTURE_DOMAIN_ROUTE_REJECTED:${route}:${result?.code ?? status}`,
      ),
      { fields: result?.fields },
    );
  return result.item;
}

async function receiptsFor(db, namespace) {
  if (typeof db.auditPage !== "function")
    return db.data.audit_log.filter(
      (item) =>
        item.action === "rental_seed_created" && item.entityId === namespace,
    );
  const items = [];
  for (let offset = 0; ; offset += 500) {
    const page = await db.auditPage({
      entityId: namespace,
      query: "rental_seed_created",
      limit: 500,
      offset,
    }, { fixtureReceipts: true });
    items.push(
      ...page.items.filter((item) => item.action === "rental_seed_created"),
    );
    if (items.length >= page.total || page.items.length < 500) return items;
  }
}

/** Hydrates local work through the same domain mutations as the application.
 * Native master rows and financial ledgers are read-only inputs, never seeded.
 * Requested workflow outcomes remain an action plan until their real guards,
 * photographs, approvals and acceptance have actually been satisfied.
 */
export async function hydrateCrm(db, dataset, index, bootstrap, inputs, { environment = "test" } = {}) {
  const r = dataset.records;
  const identities = resolveImportedIdentities(
    index,
    db.data,
    bootstrap.sources,
    { environment },
  ).mapping;
  const actor = db.getById("users", bootstrap.admin.id);
  if (
    !actor ||
    actor.role !== "admin" ||
    bootstrap.namespace !== dataset.namespace
  )
    throw Error("VERIFIED_FIXTURE_ADMIN_REQUIRED");
  const receipts = new Map(
    (await receiptsFor(db, dataset.namespace)).map((record) => [
      record.changes.key,
      record.changes,
    ]),
  );
  const counts = { created: 0, preserved: 0 };
  const credentials = [
    {
      logicalId: bootstrap.admin.logicalId,
      id: actor.id,
      fullName: actor.full_name,
      role: "admin",
      email: bootstrap.admin.email,
      password: bootstrap.admin.password,
      loginMethod: "password-and-mfa",
    },
  ];
  identities[`users/${bootstrap.admin.logicalId}`] = actor.id;
  const local = (table, id) => {
    const found = identities[`${table}/${id}`];
    if (!found) throw Error(`MISSING_RESOLVED_FIXTURE_ID:${table}/${id}`);
    return found;
  };
  const ensure = async (table, row, body, create) => {
    const key = `${table}/${row.id}`,
      definitionHash = contentHash(body),
      old = receipts.get(key);
    if (old) {
      if (
        old.definitionHash !== definitionHash ||
        !db.getById(table, old.localId)
      )
        throw Error(`FIXTURE_RECEIPT_CONFLICT:${key}`);
      identities[key] = old.localId;
      counts.preserved++;
      return db.getById(table, old.localId);
    }
    const record = await create();
    if (!record?.id || !db.getById(table, record.id))
      throw Error(`FIXTURE_CREATED_RECORD_MISSING:${key}`);
    identities[key] = record.id;
    db.audit(
      actor,
      "rental_seed_created",
      "rental_dataset",
      dataset.namespace,
      {
        key,
        definitionHash,
        localId: record.id,
        table,
        origin: "site_fixture",
        baseIdentityHash: index.baseIdentityHash,
        externalDelivery: false,
      },
    );
    counts.created++;
    return record;
  };
  for (const person of r.people.filter(
    (person) => person.role !== "admin" && person.role !== "tenant",
  )) {
    const body = {
      fullName: person.fullName,
      email: person.email,
      phone: person.phone,
      role: person.role,
      propertyId: local("properties", person.propertyIds[0]),
    };
    const user = await ensure("users", person, body, () => {
      const user = db.createUser({
        ...body,
        password: inputs.passwords[person.id],
      });
      if (
        ["electrician", "technician", "engineer", "dispatcher"].includes(
          person.persona,
        )
      )
        updateUser(db, actor, user.id, { specialty: person.persona });
      return user;
    });
    credentials.push({
      logicalId: person.id,
      id: user.id,
      fullName: user.full_name,
      role: user.role,
      persona: person.persona,
      email: person.email,
      password: inputs.passwords[person.id],
      loginMethod: "password",
    });
  }
  for (const tenant of r.tenants) {
    const tenantId = local("tenants", tenant.id);
    const contact = r.people.find(
      (person) => person.id === tenant.contactPersonId,
    );
    const nativeParty = db.getById("tenants", tenantId);
    if (!contact?.phone || !contact.fullName)
      throw Error("MANIFEST_CONTACT_PROFILE_REQUIRED");
    const user = await ensure(
      "users",
      contact,
      {
        tenantId,
        role: "tenant",
        phone: contact.phone,
        fullName: contact.fullName,
        profileOrigin: "site_fixture",
      },
      () => {
        const current = db.getTenantPortalUser(tenantId);
        if (current) return current;
        const id = db.syncTenantPortalUser({
          ...nativeParty,
          phone: contact.phone,
          contact_name: contact.fullName,
        });
        const created = db.getUserById(id);
        db.validateUserPayload(created);
        return created;
      },
    );
    identities[`users/${tenant.contactPersonId}`] = user.id;
    credentials.push({
      logicalId: tenant.contactPersonId,
      id: user.id,
      fullName: user.full_name,
      role: "tenant",
      persona: "tenant_representative",
      phone: user.phone,
      loginMethod: "phone-otp",
      actualExternalOtpDelivery: false,
    });
  }
  for (const owner of r.people.filter((person) => person.persona === "owner")) {
    const body = {
      fullName: owner.fullName,
      email: owner.email,
      phone: owner.phone,
    };
    const user = await ensure("users", owner, body, () =>
      ordinaryRoute(
        createContextAccessRoutes,
        db,
        actor,
        "/api/access/participants",
        { ...body, password: inputs.passwords[owner.id] },
      ),
    );
    credentials.push({
      logicalId: owner.id,
      id: user.id,
      fullName: user.full_name,
      role: "tenant",
      persona: "owner",
      phone: owner.phone,
      loginMethod: "phone-otp",
      actualExternalOtpDelivery: false,
    });
  }
  for (const lease of r.leases.filter(
    (lease) => lease.accountingMaster !== "one_c",
  )) {
    const body = {
      tenantId: local("tenants", lease.tenantId),
      unitId: local("units", lease.unitId),
      contractNumber: lease.contractNumber,
      stage: lease.stage,
      startDate: lease.startDate,
      endDate: lease.endDate,
      ratePerSqm: lease.ratePerSqmMinor / 100,
      deposit: lease.depositMinor / 100,
      indexationPct: lease.indexationPct,
    };
    await ensure("leases", lease, body, () => db.createLease(body));
  }
  for (const invoice of r.invoices) {
    const lease = r.leases.find((lease) => lease.id === invoice.leaseId);
    if (
      invoice.accountingMaster !== "local" ||
      lease?.accountingMaster !== "local"
    )
      throw Error("LOCAL_INVOICE_MUST_NOT_REPLACE_NATIVE_LEDGER");
    const body = {
      leaseId: local("leases", invoice.leaseId),
      period: invoice.period,
      rentAmount: invoice.rentMinor / 100,
      variableAmount: invoice.variableMinor / 100,
      totalAmount: invoice.totalMinor / 100,
      dueDate: invoice.dueDate,
    };
    await ensure("billing_invoices", invoice, body, () =>
      db.createBillingInvoice(body),
    );
  }
  for (const payment of r.payments) {
    const body = {
      invoiceId: local("billing_invoices", payment.invoiceId),
      amount: payment.amountMinor / 100,
      paidAt: payment.paidAt.slice(0, 10),
      method: payment.method,
      reference: payment.reference,
    };
    await ensure("billing_payments", payment, body, () =>
      db.createBillingPayment(body),
    );
  }
  for (const assignment of r.assignments) {
    const table = {
      property: "properties",
      unit: "units",
      lease: "leases",
      account: "personal_accounts",
    }[assignment.scopeType];
    const body = {
      userId: local("users", assignment.personId),
      businessRole: assignment.businessRole,
      scopeType: assignment.scopeType,
      scopeId: local(table, assignment.scopeId),
      permissions: assignment.permissions,
      validFrom: assignment.validFrom,
      validTo: assignment.validTo,
      retainHistory: assignment.retainHistory,
      reason: "Назначение по согласованной роли в учебном наборе",
      updatedAt: null,
    };
    await ensure(
      "user_assignments",
      assignment,
      { ...body, updatedAt: undefined },
      () => {
        const automatic = db.data.user_assignments.find(
          (old) =>
            old.userId === body.userId &&
            old.businessRole === body.businessRole &&
            old.scopeType === body.scopeType &&
            old.scopeId === body.scopeId &&
            !old.revokedAt,
        );
        return saveAssignment(db, actor, automatic?.id ?? null, {
          ...body,
          updatedAt: automatic?.updatedAt,
        });
      },
    );
  }
  for (const team of r.teams) {
    const body = {
      propertyId: local("properties", team.propertyId),
      name: team.name,
      memberIds: team.memberIds.map((id) => local("users", id)),
      active: team.active,
      updatedAt: null,
    };
    await ensure("service_teams", team, body, () =>
      saveDispatch(db, actor, "teams", null, body),
    );
  }
  for (const rule of r.dispatchRules) {
    const body = {
      propertyId: local("properties", rule.propertyId),
      category: rule.category,
      teamId: local("service_teams", rule.teamId),
      reviewerId: local("users", rule.reviewerId),
      active: rule.active,
      updatedAt: null,
    };
    await ensure("dispatch_rules", rule, body, () =>
      saveDispatch(db, actor, "rules", null, body),
    );
  }
  for (const equipment of r.equipment) {
    const body = {
      propertyId: local("properties", equipment.propertyId),
      unitId: local("units", equipment.unitId),
      name: equipment.name,
      type: "engineering",
      serialNumber: equipment.serialNumber,
      responsibleId: local("users", equipment.responsibleId),
      status:
        {
          operational: "active",
          servicing: "maintenance",
          decommissioned: "retired",
        }[equipment.condition] ?? "active",
      cost: 0,
      specifications: "",
      photoUrl: "",
    };
    await ensure("equipment", equipment, body, () =>
      saveOperation(db, actor, "equipment", null, body),
    );
  }
  for (const service of r.services) {
    const body = {
      propertyId: local("properties", service.propertyId),
      name: service.name,
      paid: service.paid,
      basePrice: service.basePriceMinor / 100,
      active: service.active,
      hourlyRate: 0,
      description: "",
      specialty: "",
    };
    await ensure("service_catalog", service, body, () =>
      saveOperation(db, actor, "services", null, body),
    );
  }
  for (const plan of r.maintenancePlans) {
    const body = {
      propertyId: local("properties", plan.propertyId),
      unitId: local("units", plan.unitId),
      name: plan.name,
      responsibleId: local("users", plan.assignedTo),
      responsibleTeamId: local("service_teams", plan.teamId),
      equipmentId: local("equipment", plan.equipmentId),
      nextDate: plan.nextAt.slice(0, 10),
      recurrence: plan.intervalUnit,
      intervalCount: plan.intervalValue,
      checklist: plan.checklist,
      active: true,
      instructions: "",
      normHours: 1,
      quantity: 1,
      leadDays: 0,
    };
    await ensure("maintenance_plans", plan, body, () =>
      saveOperation(db, actor, "plans", null, body),
    );
  }
  for (const period of r.readingPeriods) {
    const body = {
      propertyId: local("properties", period.propertyId),
      name: period.name,
      startsOn: period.startsOn,
      endsOn: period.endsOn,
      thresholdPercent: period.thresholdPercent,
      photoRequired: period.photoRequired,
    };
    await ensure("reading_periods", period, body, () =>
      saveReadingPeriod(db, actor, body),
    );
  }
  for (const [kind, rows] of [
    ["materials", r.materials],
    ["contractors", r.contractors],
  ]) {
    for (const item of rows) {
      const body =
        kind === "materials"
          ? {
              propertyId: local("properties", item.propertyId),
              name: item.name,
              unit: item.unit,
              price: item.priceMinor / 100,
              active: item.active,
            }
          : {
              propertyId: local("properties", item.propertyId),
              name: item.name,
              inn: item.inn,
              contact: item.contact,
              active: item.active,
            };
      await ensure(kind, item, body, () =>
        ordinaryRoute(
          createPlatformRoutes,
          db,
          actor,
          `/api/maintenance/${kind}`,
          body,
        ),
      );
    }
  }
  const outcomes = [];
  for (const ticket of r.tickets) {
    const body = {
      unitId: local("units", ticket.unitId),
      tenantId: local("tenants", ticket.tenantId),
      createdBy: local("users", ticket.createdBy),
      assignedTo: ticket.assignedTo ? local("users", ticket.assignedTo) : null,
      category: ticket.category,
      priority: ticket.priority,
      status: "new",
      title: ticket.title,
      description: ticket.description,
      leaseId: local("leases", ticket.leaseId),
      sourceChannel: "web",
      slaDueAt: ticket.dueAt,
      maintenancePlanId: ticket.planId
        ? local("maintenance_plans", ticket.planId)
        : null,
    };
    const record = await ensure("tickets", ticket, body, () =>
      db.createTicket(body),
    );
    outcomes.push({
      logicalId: ticket.id,
      ticketId: record.id,
      targetStatus: ticket.status,
      targetWorkflow: ticket.workflowState,
      actualStatus: db.getById("tickets", record.id).status,
      actualWorkflow: db.data.ticket_workflows.find(
        (w) => w.ticketId === record.id,
      )?.state,
      evidenceRequired: [
        "authorized transitions",
        ...(ticket.requireBeforePhoto ? ["before photograph"] : []),
        ...(ticket.requireAfterPhoto ? ["result photograph"] : []),
        ...(ticket.paid ? ["approved price and current account"] : []),
      ],
      completed: false,
    });
  }
  for (const comment of r.comments) {
    const authorId = local("users", comment.authorId),
      author = db.getById("users", authorId);
    const body = {
      ticketId: local("tickets", comment.ticketId),
      authorId,
      content: comment.content,
      audience: author.role === "tenant" ? "client" : "internal",
      sourceChannel: "web",
    };
    await ensure("ticket_comments", comment, body, () =>
      db.createTicketComment(body),
    );
  }
  for (const estimate of r.estimates) {
    const body = {
      propertyId: local("properties", estimate.propertyId),
      ticketId: local("tickets", estimate.ticketId),
      contractorId: local("contractors", estimate.contractorId),
      name: estimate.name,
      version: 0,
      lines: estimate.lines.map((line) => ({
        kind: line.kind,
        description: line.description,
        quantity: line.quantity,
        unit: line.unit,
        unitPrice: line.unitPriceMinor / 100,
        vatRate: estimate.vatRate,
        catalogId: null,
      })),
    };
    await ensure("estimates", estimate, body, () =>
      saveEstimate(db, actor, null, body),
    );
  }
  return {
    schemaVersion: 1,
    namespace: dataset.namespace,
    baseIdentityHash: index.baseIdentityHash,
    ...counts,
    identities,
    credentials,
    nativeFinancialBalancesSeeded: false,
    localBilling: { invoices: r.invoices.length, payments: r.payments.length },
    workflowOutcomes: outcomes,
    pending: [
      "native resource bindings beyond the verified water tranche",
      "native financial documents before ledger import",
      "real guarded ticket workflow transitions",
      "template and reference-photo attachment staging",
    ],
    externalDelivery: false,
    productionWrites: false,
    wholeRequirementsPassed: false,
  };
}

export const createPrivatePersonInputs = (dataset) => ({
  namespace: dataset.namespace,
  passwords: Object.fromEntries(
    dataset.records.people
      .filter((person) => person.role !== "admin")
      .map((person) => [
        person.id,
        crypto.randomBytes(24).toString("base64url"),
      ]),
  ),
});
