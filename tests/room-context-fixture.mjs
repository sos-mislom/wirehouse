import { fixture } from "./fixtures.mjs";
import { saveAssignment } from "../apps/api/src/domain/context-access.js";
import { saveSource, saveAccount } from "../apps/api/src/domain/accounting.js";
import { createAccountingRoutes } from "../apps/api/src/routes/accounting.js";
import { createQueriesService } from "../apps/api/src/services/queries.js";
import { createNormalizersService } from "../apps/api/src/services/normalizers.js";
import { createDomainUtilsService } from "../apps/api/src/services/domain-utils.js";

export function roomFixture() {
  const f = fixture();
  Object.assign(f.db.getById("properties", f.property.id), { name: "Логопарк Северный", address: "Москва, Складская улица, 12" });
  Object.assign(f.db.getById("properties", f.other.id), { name: "Чужой логопарк", address: "Закрытый адрес, 99" });
  // Deliberately identical labels across different properties and sources.
  f.db.getById("units", f.otherUnit.id).number = f.unit.number;
  f.db.getById("leases", f.otherLease.id).contract_number = f.lease.contract_number;
  const sources = ["Источник А", "Источник Б"].map(name => saveSource(f.db, f.admin, null, { name, environment: "test", active: true }));
  const accounts = [f.lease, f.otherLease].map((lease, i) => saveAccount(f.db, null, {
    sourceId: sources[i].id, externalId: "same-native-id", leaseId: lease.id,
    number: "ЛС-000101", validFrom: lease.start_date, validTo: null, status: "active",
  }));
  const secondAccount = saveAccount(f.db, null, {
    sourceId: sources[0].id, externalId: "second-service", leaseId: f.lease.id,
    number: "ЛС-000102", validFrom: f.lease.start_date, validTo: null, status: "active",
  });
  const user = f.db.getTenantPortalUser(f.tenant.id);
  const assign = businessRole => {
    f.db.data.user_assignments = f.db.data.user_assignments.filter(a => a.userId !== user.id);
    saveAssignment(f.db, f.admin, null, { userId: user.id, businessRole, scopeType: "lease", scopeId: f.lease.id,
      permissions: ["workspace.read", "finance.read", "documents.read"], validFrom: f.lease.start_date,
      validTo: f.lease.end_date, retainHistory: true, reason: "Обычный доступ к своему помещению" });
  };
  assign("tenant");
  const normalizers = createNormalizersService({ db: f.db });
  const queries = createQueriesService({ db: f.db, ...normalizers, ...createDomainUtilsService({}) });
  async function payload(actor = user) {
    let accounting, status = 200;
    const routes = createAccountingRoutes({ db: f.db, requireAuth: () => actor,
      ok: (_response, body) => { accounting = body; }, json: (_response, code, body) => { status = code; accounting = body; },
      getScopedLease: queries.getScopedLease, exchangeEnvironment: "test" });
    await routes({ method: "GET", headers: {} }, {}, new URL("http://localhost/api/accounting"));
    if (status !== 200) throw Error("ACCOUNTING_FIXTURE_READ_FAILED");
    return { overview: queries.buildDashboardResponse(actor), accounting, session: { token: "component-only-token", user: normalizers.sanitizeUser(actor) }, locale: "ru" };
  }
  return { ...f, user, sources, accounts, secondAccount, queries, assign, payload };
}
