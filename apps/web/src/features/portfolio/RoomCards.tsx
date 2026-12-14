import { useId } from "react";
import type { AccountingWorkspace, PersonalAccount } from "../../../../../packages/contracts/src/accounting";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { useLiveQuery } from "../../realtime/RealtimeContext";
import { formatArea, formatDate } from "../../shared/format";
import { copy, type Locale } from "../../projectData";
import type { Lease, Property, Unit } from "../../shared/types";
import { personalAccountTitle } from "../billing/personal-account-title";
import { financeHiddenProperties } from "../leases/FinanceAccessNotice";
import "./room-cards.css";

const empty: AccountingWorkspace = { sources: [], accounts: [], statements: [], links: [] };
type AccountState = "loading" | "ready" | "error" | "restricted";

/** These collections have already been filtered by the server for this actor. */
export function RoomCards({ unitId }: { unitId?: string }) {
  const { overview, session, locale } = useWorkspace();
  const canReadAccounts = hasPermission(session.user, "finance.read");
  const query = useLiveQuery<AccountingWorkspace>(
    canReadAccounts ? session.token : undefined, "/api/accounting", empty,
  );
  const accountState: AccountState = !canReadAccounts ? "restricted" : query.error ? "error"
    : query.loading && !query.hasData ? "loading" : "ready";
  const units = unitId ? overview.units.filter(unit => unit.id === unitId) : overview.units;
  const leasesHidden = new Set(financeHiddenProperties(overview, session.user.role).map(p => p.id));
  return <div className="room-cards">
    {units.length ? units.map(unit => <RoomCard key={unit.id} unit={unit}
      property={overview.properties.find(property => property.id === unit.propertyId)}
      leases={overview.leases.filter(lease => lease.unitId === unit.id)}
      accounts={accountState === "ready" ? query.data.accounts : []}
      accountState={accountState} locale={locale} leasesHidden={leasesHidden.has(unit.propertyId)} />)
      : <p className="empty-state">Нет доступных помещений</p>}
  </div>;
}

export function RoomCard({ unit, property, leases, accounts, accountState, locale, leasesHidden = false }: {
  unit: Unit; property?: Property; leases: Lease[]; accounts: PersonalAccount[];
  accountState: AccountState; locale: Locale; leasesHidden?: boolean;
}) {
  const titleId = useId(), t = copy[locale];
  // Join only exact record identities. Equal room, contract or account numbers
  // in another property/source must never attach a different actor's records.
  const linkedLeases = leases.filter(lease => lease.unitId === unit.id);
  const leaseIds = new Set(linkedLeases.map(lease => lease.id));
  const linkedAccounts = accounts.filter(account => leaseIds.has(account.leaseId));
  return <article className="mvp-card room-card" aria-labelledby={titleId}>
    <header className="room-card__head">
      <div><h3 id={titleId}>Помещение {unit.number}</h3>
        <p>{property?.name ?? unit.propertyName ?? "Объект не указан"}</p></div>
      <span className={`status-pill status-pill--${unit.status}`}>
        {t.unitStatuses[unit.status as keyof typeof t.unitStatuses] ?? unit.status}
      </span>
    </header>
    <dl className="room-card__facts">
      <div className="room-card__address"><dt>Адрес</dt><dd>{property?.address || "Не указан"}</dd></div>
      <div><dt>Корпус</dt><dd>{unit.building || "Не указан"}</dd></div>
      <div><dt>Тип помещения</dt><dd>{t.unitTypes[unit.type as keyof typeof t.unitTypes] ?? unit.type}</dd></div>
      <div><dt>Площадь</dt><dd>{formatArea(unit.area, locale)}</dd></div>
      <div><dt>Этаж</dt><dd>{unit.floor}</dd></div>
      {unit.temperatureRegime && <div><dt>{t.fields.temperatureRegime}</dt><dd>{unit.temperatureRegime}</dd></div>}
      {unit.ceilingHeight > 0 && <div><dt>{t.fields.ceilingHeight}</dt><dd>{unit.ceilingHeight}</dd></div>}
      {unit.description && <div className="room-card__address"><dt>{t.fields.legend}</dt><dd>{unit.description}</dd></div>}
    </dl>
    <section className="room-card__links" aria-label="Договоры помещения">
      <h4>Договоры</h4>
      {linkedLeases.length ? <ul>{linkedLeases.map(lease => <li key={lease.id}>
        <div><strong>{lease.contractNumber}</strong>
          <small>{formatDate(lease.startDate, locale)} — {formatDate(lease.endDate, locale)}</small></div>
        <span>{t.leaseStages[lease.stage as keyof typeof t.leaseStages] ?? lease.stage}</span>
      </li>)}</ul> : <p className="room-card__empty">{leasesHidden
        ? "Нет доступа к договорам этого объекта. Доступ выдаёт администратор."
        : "Договоров нет"}</p>}
    </section>
    <section className="room-card__links" aria-label="Лицевые счета помещения" aria-busy={accountState === "loading" || undefined}>
      <h4>Лицевые счета</h4>
      {accountState !== "ready" ? <p className="room-card__empty" role={accountState === "error" ? "alert" : "status"}>
        {accountState === "loading" ? "Загружаем лицевые счета…" : accountState === "error"
          ? "Не удалось загрузить лицевые счета" : "Нет доступа к лицевым счетам"}
      </p> : linkedAccounts.length ? <ul>{linkedAccounts.map(account => <li key={account.id}>
        <div><strong>{personalAccountTitle(account.number)}</strong>
          <small>Договор {linkedLeases.find(lease => lease.id === account.leaseId)?.contractNumber}</small></div>
        <span>{account.status === "closed" ? "Закрыт" : "Действует"}</span>
      </li>)}</ul> : <p className="room-card__empty">Нет доступных лицевых счетов</p>}
    </section>
  </article>;
}
