import { presentTicket } from "../../domain/ticket-view.js";
import { contextCan } from "../../domain/context-access.js";
import { canImport } from "../../domain/import-access.js";
import { canReadInvoice } from "../../domain/financial-access.js";
import { canReadNotification } from "../../domain/notification-access.js";
import {
  isCriticalTicket,
  isOpenTicket,
} from "../../../../../packages/contracts/src/domain.js";

// "1 объект", "3 объекта", "11 объектов": export scopes are read by people.
const countRu = (count, [one, few, many]) =>
  `${count} ${count % 100 >= 11 && count % 100 <= 14 ? many : count % 10 === 1 ? one : count % 10 >= 2 && count % 10 <= 4 ? few : many}`;

export function createWorkspaceQueries(deps) {
  const {
    activeLeaseStages,
    db,
    sumBy,
    roundMetric,
    priorityWeights,
    daysUntilIso,
    compareNotifications,
    roleWeights,
    compareByDateDesc,
    normalizeProperty,
    normalizeUnit,
    normalizeLease,
    normalizeTenant,
    normalizeBillingInvoice,
    normalizeNotification,
    normalizeTicket,
    normalizeTicketComment,
    translateStatus,
    notificationToneWeights,
    buildFinanceSummary,
  } = deps;

  const buildNotifications = (scoped, scopedTickets) => {
    const ticketItems = scopedTickets
      .filter((ticket) => isOpenTicket(ticket.status))
      .map((ticket) => ({
        id: `ticket-${ticket.id}`,
        tone:
          priorityWeights[ticket.priority] >= 4
            ? "critical"
            : priorityWeights[ticket.priority] >= 3
              ? "warning"
              : "info",
        title: `${ticket.number} · ${ticket.title}`,
        message: `${ticket.propertyName ?? "Объект"} · ${ticket.unitNumber ?? "—"} · ${ticket.tenantName ?? "Без арендатора"}`,
        createdAt: ticket.updatedAt,
        propertyName: ticket.propertyName ?? null,
        entityType: "ticket",
        entityId: ticket.id,
        unread: priorityWeights[ticket.priority] >= 3,
      }));
    const leaseItems = scoped.leases
      .filter((lease) => activeLeaseStages.has(lease.stage))
      .map((lease) => {
        const remainingDays = daysUntilIso(lease.endDate);
        return {
          id: `lease-${lease.id}`,
          tone:
            remainingDays <= 15
              ? "critical"
              : remainingDays <= 45
                ? "warning"
                : "info",
          title: `Договор ${lease.contractNumber}`,
          message: `${lease.tenantName ?? "Арендатор"} · ${lease.propertyName ?? "Объект"} · ${remainingDays < 0 ? `истёк ${Math.abs(remainingDays)} дн. назад` : `${remainingDays} дн. до завершения`}`,
          createdAt: lease.updatedAt,
          propertyName: lease.propertyName ?? null,
          entityType: "lease",
          entityId: lease.id,
          unread: remainingDays <= 45,
        };
      })
      .filter((item) => item.tone !== "info" || scoped.leases.length <= 2);
    const unitItems = scoped.units
      .filter((unit) => ["vacant", "maintenance"].includes(unit.status))
      .map((unit) => ({
        id: `unit-${unit.id}`,
        tone: unit.status === "maintenance" ? "warning" : "info",
        title: `${unit.propertyName ?? "Объект"} · ${unit.number}`,
        message:
          unit.status === "maintenance"
            ? "Помещение находится в техобслуживании и давит на OPEX."
            : "Есть доступный вакантный блок для нового договора.",
        createdAt: unit.updatedAt,
        propertyName: unit.propertyName ?? null,
        entityType: "unit",
        entityId: unit.id,
        unread: unit.status === "maintenance",
      }));

    return [...ticketItems, ...leaseItems, ...unitItems].sort(
      compareNotifications,
    );
  };

  const totalsSafe = (items, selector) => sumBy(items, selector);

  const buildTeamSummary = (user, scopedProperties, scopedTickets) => {
    const propertyIds = new Set(
      scopedProperties
        .filter((property) => contextCan(db, user, "workspace.read", "properties", property.id))
        .map((property) => property.id),
    );
    const propertyById = new Map(
      scopedProperties.map((property) => [property.id, property]),
    );
    const users = db
      .listUsers()
      .filter((member) => member.role !== "tenant")
      .filter((member) => {
        if (user.role === "admin" || member.id === user.id) return true;
        if (!propertyIds.size) return false;
        return member.role === "admin" || propertyIds.has(member.property_id);
      })
      .sort((left, right) => {
        const roleDelta =
          (roleWeights[left.role] ?? 99) - (roleWeights[right.role] ?? 99);
        if (roleDelta !== 0) {
          return roleDelta;
        }

        return String(left.full_name).localeCompare(
          String(right.full_name),
          "ru",
        );
      });

    return users.map((member) => {
      const assignedTickets = scopedTickets.filter(
        (ticket) =>
          ticket.assignedTo === member.id && isOpenTicket(ticket.status),
      );
      const urgentTicketCount = assignedTickets.filter(isCriticalTicket).length;
      const propertyName = member.property_id
        ? (propertyById.get(member.property_id)?.name ?? null)
        : null;
      const focusTicket = [...assignedTickets].sort((left, right) => {
        const priorityDelta =
          (priorityWeights[right.priority] ?? 0) -
          (priorityWeights[left.priority] ?? 0);
        if (priorityDelta !== 0) {
          return priorityDelta;
        }

        return compareByDateDesc(left.updatedAt, right.updatedAt);
      })[0];

      return {
        id: member.id,
        fullName: member.full_name,
        isActive: member.is_active === 1,
        specialty: member.specialty ?? "",
        role: member.role,
        propertyId: member.property_id,
        propertyName,
        email: member.email,
        phone: member.phone,
        assignedTicketCount: assignedTickets.length,
        urgentTicketCount,
        openTicketCount: assignedTickets.filter((ticket) =>
          isOpenTicket(ticket.status),
        ).length,
        shift:
          member.role === "admin"
            ? "HQ / сквозной контроль"
            : member.role === "manager"
              ? "08:00–17:00"
              : "Сменный пост 24/7",
        focus:
          focusTicket?.title ??
          (member.role === "admin"
            ? "Портфель и SLA"
            : "Текущая операционная смена"),
        lastLoginAt: member.last_login_at,
        isCurrentUser: member.id === user.id,
      };
    });
  };

  const buildExportQueue = (scoped, scopedTickets) => {
    const latestLeaseUpdate =
      [...scoped.leases].sort((left, right) =>
        compareByDateDesc(left.updatedAt, right.updatedAt),
      )[0]?.updatedAt ?? new Date().toISOString();
    const latestTicketUpdate =
      [...scopedTickets].sort((left, right) =>
        compareByDateDesc(left.updatedAt, right.updatedAt),
      )[0]?.updatedAt ?? latestLeaseUpdate;
    const scopedLeaseIds = new Set(scoped.leases.map((lease) => lease.id));
    const scopedInvoices = db
      .listBillingInvoices()
      .map(normalizeBillingInvoice)
      .filter((invoice) => scopedLeaseIds.has(invoice.leaseId));
    const latestBillingUpdate =
      [...scopedInvoices].sort((left, right) =>
        compareByDateDesc(left.updatedAt, right.updatedAt),
      )[0]?.updatedAt ?? latestLeaseUpdate;

    return [
      {
        id: "rent-roll",
        name: "Реестр аренды",
        format: "XLSX",
        cadence: "По запросу",
        scope: `${countRu(scoped.tenants.length, ["арендатор", "арендатора", "арендаторов"])} / ${countRu(scoped.leases.length, ["договор", "договора", "договоров"])}`,
        status: "ready",
        updatedAt: latestLeaseUpdate,
      },
      {
        id: "service-digest",
        name: "Отчёт по заявкам",
        format: "XLSX",
        cadence: "По запросу",
        // All tickets, closed included: say so, the menu counts only open ones.
        scope: `${countRu(scopedTickets.length, ["заявка", "заявки", "заявок"])}, включая закрытые`,
        status: "ready",
        updatedAt: latestTicketUpdate,
      },
      {
        id: "cashflow",
        name: "План доходов и расходов",
        format: "XLSX",
        cadence: "По запросу",
        scope: countRu(scoped.properties.length, ["объект", "объекта", "объектов"]),
        status: "ready",
        updatedAt: latestLeaseUpdate,
      },
      {
        id: "billing-ledger",
        name: "Реестр счетов и оплат",
        format: "XLSX",
        cadence: "По запросу",
        scope: countRu(scopedInvoices.length, ["счёт", "счёта", "счетов"]),
        status: "ready",
        updatedAt: latestBillingUpdate,
      },
    ];
  };

  const getScopedLease = (user, leaseId) =>
    buildScopedCollections(user).leases.find((item) => item.id === leaseId) ??
    null;

  const buildScopedCollections = (user) => {
    const properties = db.listProperties().map(normalizeProperty);
    const units = db.listUnits().map(normalizeUnit);
    const leases = db.listLeases().map(normalizeLease);
    const tenants = db.listTenants().map(normalizeTenant);

    let scopedProperties = properties;
    let scopedUnits = units;
    let scopedLeases = leases;
    let scopedTenants = tenants;

    scopedUnits = units.filter((unit) =>
      contextCan(db, user, "workspace.read", "units", unit.id),
    );
    scopedLeases = leases.filter((lease) =>
      contextCan(db, user, "finance.read", "leases", lease.id),
    );
    const visibleTenantIds = new Set(
      scopedLeases.map((lease) => lease.tenantId),
    );
    scopedTenants =
      user.role === "admin"
        ? tenants
        : tenants.filter((tenant) => visibleTenantIds.has(tenant.id));
    const visiblePropertyIds = new Set(
      scopedUnits.map((unit) => unit.propertyId),
    );
    scopedProperties = properties.filter(
      (property) =>
        visiblePropertyIds.has(property.id) ||
        contextCan(db, user, "workspace.read", "properties", property.id),
    );

    if (user.role === "tenant")
      scopedUnits = scopedUnits.map((unit) =>
        scopedLeases.some(
          (l) =>
            l.unitId === unit.id &&
            activeLeaseStages.has(l.stage) &&
            l.startDate <= new Date().toISOString().slice(0, 10) &&
            l.endDate >= new Date().toISOString().slice(0, 10),
        )
          ? unit
          : { ...unit, tenantName: null, leaseStage: null, leaseEndDate: null },
      );
    const leaseCounts = new Map();
    for (const lease of scopedLeases) {
      if (lease.stage === "terminated") {
        continue;
      }

      leaseCounts.set(
        lease.tenantId,
        (leaseCounts.get(lease.tenantId) ?? 0) + 1,
      );
    }

    return {
      financePropertyIds: scopedProperties
        .filter((p) => contextCan(db, user, "finance.read", "properties", p.id))
        .map((p) => p.id),
      properties: scopedProperties,
      units: scopedUnits,
      tenants: scopedTenants.map((tenant) => {
        const leaseIds = new Set(
          scopedLeases.filter((l) => l.tenantId === tenant.id).map((l) => l.id),
        );
        const invoices = db
          .listBillingInvoices({ tenantId: tenant.id })
          .filter(
            (i) => leaseIds.has(i.lease_id) && canReadInvoice(db, user, i),
          );
        const billed = sumBy(invoices, (i) => i.total_amount);
        return {
          ...tenant,
          leaseCount: leaseCounts.get(tenant.id) ?? 0,
          paymentDiscipline: billed
            ? roundMetric(
                (sumBy(invoices, (i) => i.paid_amount) / billed) * 100,
              )
            : 0,
        };
      }),
      leases: scopedLeases,
    };
  };

  const buildDashboardResponse = (user) => {
    const scoped = buildScopedCollections(user);
    const scopedTickets = getScopedTickets(user);
    const totals = {
      property_count: scoped.properties.length,
      total_rentable_area: sumBy(
        scoped.properties,
        (property) => property.rentableArea,
      ),
      unit_count: scoped.units.length,
      occupied_area: sumBy(
        scoped.units.filter((unit) => unit.status === "occupied"),
        (unit) => unit.area,
      ),
      vacant_area: sumBy(
        scoped.units.filter((unit) => unit.status === "vacant"),
        (unit) => unit.area,
      ),
      tenant_count: scoped.tenants.length,
      active_lease_count: scoped.leases.filter((lease) =>
        activeLeaseStages.has(lease.stage),
      ).length,
    };

    const expiringLeaseCount = scoped.leases.filter((lease) => {
      if (!activeLeaseStages.has(lease.stage)) {
        return false;
      }

      const ms = new Date(lease.endDate).getTime() - Date.now();
      const remainingDays = Math.ceil(ms / (1000 * 60 * 60 * 24));
      return remainingDays <= 45;
    }).length;

    const occupancyRate =
      totals.total_rentable_area > 0
        ? Number(
            ((totals.occupied_area / totals.total_rentable_area) * 100).toFixed(
              1,
            ),
          )
        : 0;
    const finance = buildFinanceSummary(user, scoped);
    const persistedNotifications = db
      .listNotificationsForUser(user.id)
      .map(normalizeNotification)
      .filter((notification) => canReadNotification(db, user, notification));
    const generatedNotifications = buildNotifications(
      scoped,
      scopedTickets,
    ).map((n) => {
      const receipt = db.data.notification_reads.find(
        (r) => r.userId === user.id && r.notificationId === n.id,
      );
      return {
        ...n,
        unread: n.unread && (!receipt || receipt.version !== n.createdAt),
      };
    });
    const persistedEntities = new Set(
      persistedNotifications.map((n) => `${n.entityType}:${n.entityId}`),
    );
    const notifications = [
      ...persistedNotifications,
      ...generatedNotifications.filter(
        (n) => !persistedEntities.has(`${n.entityType}:${n.entityId}`),
      ),
    ].sort(compareNotifications);
    const exports = buildExportQueue(scoped, scopedTickets);

    if (user.role === "worker") {
      return {
        totals: {
          property_count: scoped.properties.length,
          unit_count: scoped.units.length,
          assigned_ticket_count: scopedTickets.length,
        },
        occupancyRate: 0,
        expiringLeaseCount: 0,
        notifications,
        properties: scoped.properties,
        units: scoped.units,
        tenants: [],
        leases: [],
      };
    }

    if (user.role === "tenant") {
      return {
        totals,
        occupancyRate,
        expiringLeaseCount,
        notifications,
        team: [],
        exports: [],
        ...scoped,
      };
    }

    return {
      totals,
      occupancyRate,
      expiringLeaseCount,
      finance,
      notifications,
      team: buildTeamSummary(user, scoped.properties, scopedTickets),
      exports,
      canImport: canImport(db, user),
      ...scoped,
    };
  };

  const getScopedTickets = (user, id) => {
    const tickets = db.listTickets({ id, actor: user }).map(normalizeTicket);
    const accounts = new Map(db.data.ticket_workflows.map(row => [row.ticketId, row.accountId]));

    return tickets
      .filter(
        (ticket) =>
          contextCan(db, user, "workspace.read", "tickets", ticket.id) &&
          (user.role !== "worker" || ticket.assignedTo === user.id),
      )
      .map((ticket) => presentTicket(db, user, ticket, accounts.get(ticket.id) ?? null, ticket.commentCount));
  };

  const getTicketForUser = (user, ticketId) =>
    getScopedTickets(user, ticketId).find((ticket) => ticket.id === ticketId) ?? null;

  const getTenantForUser = (user, tenantId) =>
    buildScopedCollections(user).tenants.find(
      (tenant) => tenant.id === tenantId,
    ) ?? null;

  const canUseUnit = (user, unitId) => {
    return contextCan(db, user, "tickets.write", "units", unitId);
  };

  const hydrateTicket = (ticketId) =>
    db
      .listTickets({ id: ticketId })
      .map(normalizeTicket)
      .find((ticket) => ticket.id === ticketId) ?? null;

  const hydrateTicketComment = (ticketId, commentId) =>
    db
      .listTicketComments(ticketId)
      .map(normalizeTicketComment)
      .find((comment) => comment.id === commentId) ?? null;

  return {
    buildNotifications,
    totalsSafe,
    buildTeamSummary,
    buildExportQueue,
    getScopedLease,
    buildScopedCollections,
    buildDashboardResponse,
    getScopedTickets,
    getTicketForUser,
    getTenantForUser,
    canUseUnit,
    hydrateTicket,
    hydrateTicketComment,
  };
}
