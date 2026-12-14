import { localDay } from "../../shared/calendar";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ExchangeJournal } from "./ExchangeJournal";
import { IntegrationOperations } from "./IntegrationOperations";
import type {
  AccountingWorkspace as Data,
  AccountingSource,
} from "../../../../../packages/contracts/src/accounting";
import { hasPermission } from "../../../../../packages/contracts/src/permissions";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest } from "../../api/client";
import { isRequestCancelled } from "../../api/read-errors";
import { Badge, Button, IconButton, Input, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { DocumentRegistry } from "./DocumentRegistry";
import { AccountActivity } from "./AccountActivity";
import { AccountStatementLines } from "./AccountStatementLines";
import { formatBillingMoney } from "../billing/format";
import { personalAccountTitle } from "../billing/personal-account-title";
import { ActionIcon, Feedback, Register, date, useResource } from "./shared";
import "../billing/workspace.css";

export type AccountingView = "accounts" | "sources" | "links" | "exchange";
const initial: Data = { sources: [], accounts: [], statements: [], links: [] };
const entityNames: Record<string, string> = {
  properties: "Объект",
  units: "Помещение",
  tenants: "Контрагент",
  leases: "Договор",
  meters: "Прибор учёта",
  personal_accounts: "Лицевой счёт",
};
function accountLocation(a: Data["accounts"][number]) {
  return [
    a.propertyName,
    a.unitBuilding && (/^корпус\s/i.test(a.unitBuilding) ? a.unitBuilding : `корпус ${a.unitBuilding}`),
    a.unitEntrance && (/^(подъезд|въезд)\s/i.test(a.unitEntrance) ? a.unitEntrance : `подъезд ${a.unitEntrance}`),
    a.unitFloor != null && `этаж ${a.unitFloor}`,
    a.unitNumber ? `Помещение ${a.unitNumber}` : "Помещение не указано",
  ].filter(Boolean).join(" · ");
}

type Panel =
  | "account"
  | "account-create"
  | "source-create"
  | "source-key"
  | "link-create"
  | null;

export function AccountingWorkspace({
  view = "accounts",
  hideEmptyAccounts = false,
}: {
  view?: AccountingView;
  hideEmptyAccounts?: boolean;
}) {
  const { session, overview, operations, locale, accountingNotification, setAccountingNotification } = useWorkspace();
  const { token, user } = session;
  const resource = useResource(token, "/api/accounting", initial);
  const { data, busy, run } = resource;
  const [selected, setSelected] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [status, setStatus] = useState("");
  const [secret, setSecret] = useState("");
  const [panel, setPanel] = useState<Panel>(null);
  const [accountView, setAccountView] = useState("details");
  const [statementPeriod, setStatementPeriod] = useState("");
  const [dirty, setDirty] = useState(false);
  const [keySource, setKeySource] = useState("");
  const [mappingKind, setMappingKind] = useState("properties");
  const [mappingMode, setMappingMode] = useState("reference");
  const [sourceView, setSourceView] = useState("sources");
  const handledAccountRequest = useRef<string | null>(null);
  const pendingAccountRead = useRef(resource.refreshing);
  pendingAccountRead.current = resource.refreshing;
  const loadAccounting = resource.load;
  const setAccountingError = resource.setError;
  useEffect(() => {
    const intent = accountingNotification;
    if (!intent || handledAccountRequest.current === intent.requestId) return;
    let active = true;
    const joinedEarlierRead = pendingAccountRead.current;
    void (async () => {
      try {
        let fresh = await loadAccounting();
        // A read already in flight may have started before the notified commit.
        if (active && joinedEarlierRead) fresh = await loadAccounting();
        if (!active) return;
        handledAccountRequest.current = intent.requestId;
        setAccountingNotification((current) => current?.requestId === intent.requestId ? null : current);
        const statement = fresh.statements.find((item) => item.id === intent.id);
        const target = statement && fresh.accounts.find((item) => item.id === statement.accountId);
        if (!statement || !target) {
          setAccountingError("Выписка недоступна. Возможно, изменились права доступа.");
          return;
        }
        setSelected(target.id);
        setStatementPeriod(statement.period);
        setAccountView("details");
        setDirty(false);
        setPanel("account");
        setAccountingError("");
      } catch (error) {
        if (!active || isRequestCancelled(error)) return;
        handledAccountRequest.current = intent.requestId;
        setAccountingNotification((current) => current?.requestId === intent.requestId ? null : current);
        setAccountingError(error instanceof Error ? error.message : "Не удалось открыть выписку");
      }
    })();
    return () => { active = false; };
  }, [accountingNotification, token, loadAccounting, setAccountingNotification, setAccountingError]);
  const formId = useId();
  const canManage = hasPermission(user, "accounting.manage");
  const canJournal =
    canManage &&
    user.role === "admin" &&
    hasPermission(user, "exchange.manage");
  const account = data.accounts.find((a) => a.id === selected);
  const statements = useMemo(() => account
    ? data.statements
        .filter((statement) => statement.accountId === account.id)
        .sort((a, b) => b.period.localeCompare(a.period) || b.asOf.localeCompare(a.asOf))
    : [], [account, data.statements]);
  const months = [...new Set(statements.map((statement) => statement.period))];
  const month = months.includes(statementPeriod) ? statementPeriod : "";
  const visibleStatements = month
    ? statements.filter((statement) => statement.period === month)
    : statements;
  const groupedAccounts = useMemo(() => [...data.accounts].sort((a, b) =>
    (a.propertyName ?? "").localeCompare(b.propertyName ?? "", "ru") ||
    a.propertyId.localeCompare(b.propertyId) ||
    (a.unitNumber ?? "").localeCompare(b.unitNumber ?? "", "ru", { numeric: true }) ||
    (a.unitId ?? a.leaseId).localeCompare(b.unitId ?? b.leaseId) ||
    a.number.localeCompare(b.number, "ru", { numeric: true })
  ), [data.accounts]);
  const latestStatements = useMemo(() => {
    const latest = new Map<string, Data["statements"][number]>();
    for (const statement of data.statements) {
      const previous = latest.get(statement.accountId);
      if (!previous || statement.period > previous.period ||
          (statement.period === previous.period && statement.asOf > previous.asOf))
        latest.set(statement.accountId, statement);
    }
    return latest;
  }, [data.statements]);
  const recordsByKind: Record<string, Array<{ id: string }>> = {
    properties: overview.properties,
    units: overview.units,
    tenants: overview.tenants,
    leases: overview.leases,
    meters: operations?.meters ?? [],
    personal_accounts: data.accounts,
  };
  const contractNumber = (item: Data["accounts"][number]) =>
    item.contractNumber ??
    overview.leases.find((lease) => lease.id === item.leaseId)
      ?.contractNumber ??
    "—";
  const statementMonth = (period: string) =>
    new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(
      new Date(`${period}-01T12:00:00Z`),
    );
  const sourceName = (id: string) =>
    data.sources.find((s) => s.id === id)?.name ?? "Источник удалён";
  const selectedSource = data.sources.find((s) => s.id === keySource);
  const openPanel = (next: Panel) => {
    setDirty(false);
    resource.setError("");
    setPanel(next);
  };
  const closePanel = () => {
    setPanel(null);
    setStatementPeriod("");
    setDirty(false);
    setSecret("");
    resource.setError("");
  };
  function localLabel(type: string, id: string) {
    if (type === "properties")
      return overview.properties.find((r) => r.id === id)?.name ?? id;
    if (type === "units") {
      const unit = overview.units.find((r) => r.id === id);
      return unit ? `${unit.number} · ${unit.propertyName ?? ""}` : id;
    }
    if (type === "tenants")
      return overview.tenants.find((r) => r.id === id)?.name ?? id;
    if (type === "leases")
      return overview.leases.find((r) => r.id === id)?.contractNumber ?? id;
    if (type === "meters")
      return operations?.meters.find((r) => r.id === id)?.name ?? id;
    if (type === "personal_accounts")
      return data.accounts.find((r) => r.id === id)?.number ?? id;
    return id;
  }
  async function createSource(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      v = new FormData(form);
    const saved = await run(async () => {
      await apiRequest("/api/accounting/sources", {
        token,
        method: "POST",
        body: {
          name: v.get("name"),
          environment: v.get("environment"),
          active: true,
        },
      });
      form.reset();
    });
    if (saved) closePanel();
  }
  async function createAccount(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      v = new FormData(form);
    const saved = await run(async () => {
      await apiRequest("/api/accounting/accounts", {
        token,
        method: "POST",
        body: {
          sourceId: v.get("sourceId"),
          leaseId: v.get("leaseId"),
          number: v.get("number"),
          externalId: v.get("externalId"),
          validFrom: v.get("validFrom"),
          validTo: null,
          status: "active",
        },
      });
      form.reset();
    });
    if (saved) closePanel();
  }
  async function mapExternal(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const v = new FormData(e.currentTarget);
    const saved = await run(() =>
      apiRequest("/api/accounting/links", {
        token,
        method: "POST",
        body: {
          sourceId: v.get("sourceId"),
          entityType: v.get("entityType"),
          externalId: v.get("externalId"),
          localId: v.get("localId"),
          version: 0,
          syncMode:
            mappingKind === "personal_accounts" ? "master" : mappingMode,
        },
      }),
    );
    if (saved) closePanel();
  }
  function toggleSource(source: AccountingSource) {
    void run(
      () =>
        apiRequest(`/api/accounting/sources/${source.id}`, {
          token,
          method: "PUT",
          body: {
            name: source.name,
            environment: source.environment,
            active: !source.active,
            updatedAt: source.updatedAt,
          },
        }),
      source.active ? "Источник отключён" : "Источник включён",
    );
  }
  function sourceFilters() {
    return (
      <label>
        Источник
        <Select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
        >
          <option value="">Все источники</option>
          {data.sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  if (
    ((view === "sources" || view === "links") && !canManage) ||
    (view === "exchange" && !canJournal)
  )
    return <p className="ui-empty">Доступ к разделу ограничен.</p>;
  return (
    <div className="business-stack accounting-view">
      <Feedback error={panel ? "" : resource.error} notice={resource.notice} />
      {view === "accounts" && (!hideEmptyAccounts || data.accounts.length > 0) && (
        <Register
          title="Лицевые счета"
          empty={user.role === "tenant"
            ? "Лицевые счета появятся, когда договор подключат к расчётам. Если договор уже действует, напишите в чат управляющей компании."
            : "Лицевых счетов пока нет. Они появляются после обмена с учётной системой."}
          groupBy={groupedAccounts.some(account => account.unitNumber || account.propertyName)
            ? (a) => ({ key: a.unitId ?? a.leaseId, label: accountLocation(a) })
            : undefined}
          rows={groupedAccounts.filter(
            (a) =>
              (!sourceFilter || a.sourceId === sourceFilter) &&
              (!status || a.status === status),
          )}
          loading={resource.loading}
          selectedId={selected}
          onSelect={(a) => {
            setSelected(a.id);
            setAccountView("details");
            setStatementPeriod("");
            openPanel("account");
          }}
          searchText={(a) =>
            `${a.number} ${a.externalId} ${sourceName(a.sourceId)} ${contractNumber(a)} ${a.unitNumber ?? ""} ${a.propertyName ?? ""}`
          }
          action={
            hasPermission(user, "leases.write") && overview.leases.length > 0 &&
            data.sources.some((source) => source.active) ? (
              <IconButton
                label="Добавить лицевой счёт"
                onClick={() => openPanel("account-create")}
              >
                <ActionIcon name="plus" />
              </IconButton>
            ) : undefined
          }
          columns={[
            {
              key: "number",
              label: "Лицевой счёт",
              render: (a) => <strong>{a.number}</strong>,
            },
            {
              key: "balance",
              label: user.role === "tenant" ? "К оплате" : "Остаток",
              align: "end",
              render: (a) => {
                const statement = latestStatements.get(a.id);
                // closing = opening + charged − paid: above zero is a debt,
                // below zero an overpayment. Say which, not just the number.
                return statement ? (
                  <div className="account-context-label">
                    <strong>
                      {statement.closing > 0.005
                        ? formatBillingMoney(statement.closing, locale)
                        : statement.closing < -0.005
                          ? `Переплата ${formatBillingMoney(-statement.closing, locale)}`
                          : "Долга нет"}
                    </strong>
                    <small>{statementMonth(statement.period)}</small>
                  </div>
                ) : "Выписки пока нет";
              },
            },
            // Which accounting base issued the account matters to staff only.
            ...(user.role === "tenant"
              ? []
              : [
                  {
                    key: "source",
                    label: "Учётная система",
                    render: (a: (typeof groupedAccounts)[number]) =>
                      sourceName(a.sourceId),
                  },
                ]),
            {
              key: "lease",
              label: "Договор",
              render: (a) => contractNumber(a),
              optional: true,
            },
            {
              key: "status",
              label: "Статус",
              render: (a) => (
                <Badge tone={a.status === "active" ? "success" : "neutral"}>
                  {a.status === "active" ? "Действует" : "Закрыт"}
                </Badge>
              ),
            },
            {
              key: "period",
              label: "Срок действия",
              render: (a) =>
                `${date(a.validFrom)} — ${a.validTo ? date(a.validTo) : "бессрочно"}`,
              optional: true,
            },
          ]}
          filtersActive={Boolean(sourceFilter || status)}
          filters={
            <>
              {sourceFilters()}
              <label>
                Статус
                <Select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="">Все</option>
                  <option value="active">Действующие</option>
                  <option value="closed">Закрытые</option>
                </Select>
              </label>
            </>
          }
        />
      )}
      {view === "sources" && canJournal && <WorkspaceTabs label="Источники учёта" value={sourceView} onChange={setSourceView} items={[{id:"sources",label:"Источники"},{id:"control",label:"Контроль обмена"}]} />}
      {view === "sources" && sourceView === "control" && canJournal && <IntegrationOperations token={token} sources={data.sources} />}
      {view === "sources" && (sourceView === "sources" || !canJournal) && (
        <Register
          title="Источники учёта"
          rows={data.sources}
          loading={resource.loading}
          searchText={(source) => source.name}
          action={
            <IconButton
              label="Добавить источник"
              onClick={() => openPanel("source-create")}
            >
              <ActionIcon name="plus" />
            </IconButton>
          }
          columns={[
            {
              key: "name",
              label: "Название",
              render: (source) => <strong>{source.name}</strong>,
            },
            {
              key: "environment",
              label: "Среда",
              render: (source) =>
                source.environment === "test" ? "Тестовая" : "Рабочая",
            },
            {
              key: "active",
              label: "Состояние",
              render: (source) => (
                // "Включён" is a setting, not health: green is kept for a live exchange.
                <Badge tone="neutral">
                  {source.active ? "Включён" : "Отключён"}
                </Badge>
              ),
            },
            {
              key: "connection",
              label: "Обмен с 1С",
              render: (source) => {
                // 1С calls in about once a minute while its schedule runs.
                // Silence for longer than 15 minutes means no live exchange,
                // whatever the last successful result was.
                const silent =
                  source.active &&
                  (!source.lastSeenAt ||
                    Date.now() - Date.parse(source.lastSeenAt) > 15 * 60_000);
                const [tone, text] = source.lastError
                  ? (["danger", "Ошибка обмена"] as const)
                  : silent
                    ? (["warning", source.lastSeenAt
                        ? `Нет связи с ${new Date(source.lastSeenAt).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })}`
                        : "1С ещё не подключалась"] as const)
                    : source.lastSuccessfulAt
                      ? (["success", "Обмен выполнен"] as const)
                      : (["neutral", "Нет подтверждения"] as const);
                return (
                  <>
                    <Badge tone={tone}>{text}</Badge>
                    {source.lastSeenAt && (
                      <small>
                        {silent ? "Последний сеанс " : ""}
                        {new Date(source.lastSeenAt).toLocaleString("ru-RU")}
                      </small>
                    )}
                  </>
                );
              },
            },
            {
              key: "actions",
              label: "Действия",
              render: (source) => (
                <div className="mvp-actions">
                  <Button
                    aria-label={
                      source.active ? "Отключить источник" : "Включить источник"
                    }
                    busy={busy}
                    onClick={() => toggleSource(source)}
                  >
                    <ActionIcon name="power" />
                    {source.active ? "Отключить" : "Включить"}
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setKeySource(source.id);
                      setSecret("");
                      openPanel("source-key");
                    }}
                  >
                    <ActionIcon name="key" />
                    {source.tokenConfigured ? "Заменить ключ" : "Создать ключ"}
                  </Button>
                </div>
              ),
            },
          ]}
        />
      )}
      {view === "links" && (
        <Register
          title="Сопоставления"
          rows={data.links.filter(
            (link) => !sourceFilter || link.sourceId === sourceFilter,
          )}
          loading={resource.loading}
          searchText={(link) =>
            `${sourceName(link.sourceId)} ${link.externalId} ${localLabel(link.entityType, link.localId)}`
          }
          action={
            <IconButton
              label="Сопоставить записи"
              onClick={() => openPanel("link-create")}
            >
              <ActionIcon name="plus" />
            </IconButton>
          }
          filters={sourceFilters()}
          columns={[
            {
              key: "source",
              label: "Источник",
              render: (link) => sourceName(link.sourceId),
            },
            {
              key: "type",
              label: "Тип записи",
              render: (link) => entityNames[link.entityType] ?? "Запись",
            },
            {
              key: "local",
              label: "Запись на сайте",
              render: (link) => (
                <strong>{localLabel(link.entityType, link.localId)}</strong>
              ),
            },
            {
              key: "external",
              label: "Внешний ID",
              render: (link) => link.externalId,
            },
            {
              key: "authority",
              label: "Обновление данных",
              render: (link) => (
                <Badge
                  tone={link.syncMode === "reference" ? "neutral" : "success"}
                >
                  {link.syncMode === "reference"
                    ? "Только связь"
                    : "Основной источник"}
                </Badge>
              ),
            },
            {
              key: "actions",
              label: "",
              render: (link) =>
                link.syncMode === "reference" && user.role === "admin" ? (
                  <IconButton
                    label={`Сделать ${sourceName(link.sourceId)} основным источником`}
                    disabled={
                      busy ||
                      !data.sources.find(
                        (source) => source.id === link.sourceId,
                      )?.active
                    }
                    onClick={() =>
                      void run(
                        () =>
                          apiRequest(
                            `/api/accounting/links/${link.id}/authority`,
                            {
                              token,
                              method: "POST",
                              body: { updatedAt: link.updatedAt },
                            },
                          ),
                        "Основной источник выбран",
                      )
                    }
                  >
                    <ActionIcon name="check" />
                  </IconButton>
                ) : null,
            },
          ]}
          empty="Сопоставлений пока нет."
        />
      )}
      {view === "exchange" && (
        <ExchangeJournal token={token} sources={data.sources} />
      )}
      {panel === "account" && account && (
        <SidePanel title={personalAccountTitle(account.number)} onClose={closePanel}>
          <WorkspaceTabs
            label="Карточка лицевого счёта"
            className="account-record-tabs"
            items={[
              { id: "details", label: "Сведения" },
              ...(user.role === "tenant" ? [{ id: "activity", label: "Заявки и показания" }] : []),
              { id: "documents", label: "Документы" },
            ]}
            value={accountView}
            onChange={setAccountView}
          />
          {(account.unitNumber || account.propertyName) && <p className="account-record-context">{accountLocation(account)}</p>}
          {accountView === "activity" && user.role === "tenant" ? <AccountActivity account={account} onNavigate={closePanel} /> : accountView === "documents" ? (
            <DocumentRegistry
              entityType="personal_accounts"
              entityId={account.id}
            />
          ) : (
            <>
              <dl className="billing-invoice-summary">
                <div>
                  <dt>Источник</dt>
                  <dd>{sourceName(account.sourceId)}</dd>
                </div>
                <div>
                  <dt>Договор</dt>
                  <dd>{contractNumber(account)}</dd>
                </div>
                {canManage && (
                  <div>
                    <dt>Внешний ID</dt>
                    <dd>{account.externalId}</dd>
                  </div>
                )}
                <div>
                  <dt>Период</dt>
                  <dd>
                    {date(account.validFrom)} —{" "}
                    {account.validTo ? date(account.validTo) : "бессрочно"}
                  </dd>
                </div>
              </dl>
              <Register
                title="Начисления и оплаты"
                rows={visibleStatements}
                searchable={false}
                filters={months.length > 1 && (
                  <label className="account-statement-month">
                    Месяц выписки
                    <Select value={month} onChange={(event) => setStatementPeriod(event.target.value)}>
                      <option value="">Все месяцы</option>
                      {months.map((period) => (
                        <option key={period} value={period}>{statementMonth(period)}</option>
                      ))}
                    </Select>
                  </label>
                )}
                filtersActive={Boolean(month)}
                searchText={(statement) => statement.period}
                columns={[
                  { key: "period", label: "Месяц", render: (s) => s.period },
                  {
                    key: "opening",
                    label: "Входящий остаток",
                    align: "end",
                    render: (s) => formatBillingMoney(s.opening, locale),
                    optional: true,
                  },
                  {
                    key: "charged",
                    label: "Начислено",
                    align: "end",
                    render: (s) => formatBillingMoney(s.charged, locale),
                  },
                  {
                    key: "paid",
                    label: "Оплачено",
                    align: "end",
                    render: (s) => formatBillingMoney(s.paid, locale),
                  },
                  {
                    key: "closing",
                    label: "Исходящий остаток",
                    align: "end",
                    render: (s) => formatBillingMoney(s.closing, locale),
                  },
                  {
                    key: "date",
                    label: "По состоянию на",
                    render: (s) => date(s.asOf),
                    optional: true,
                  },
                ]}
                empty="Начислений по этому лицевому счёту пока нет."
              />
              {visibleStatements
                .filter((statement) => statement.lines.length > 0)
                .map((statement) => (
                  <section
                    className="account-statement-detail"
                    key={statement.id}
                    aria-label={`Услуги за ${statementMonth(statement.period)}`}
                  >
                    <h3>Услуги · {statementMonth(statement.period)}</h3>
                    <AccountStatementLines
                      lines={statement.lines}
                      locale={locale}
                    />
                  </section>
                ))}
            </>
          )}
        </SidePanel>
      )}
      {panel === "account-create" && hasPermission(user, "leases.write") && (
        <SidePanel
          title="Добавить лицевой счёт"
          onClose={closePanel}
          busy={busy}
          dirty={dirty}
          footer={
            <Button
              variant="primary"
              type="submit"
              form={`${formId}-account`}
              busy={busy}
            >
              Добавить ЛС
            </Button>
          }
        >
          <Feedback error={resource.error} />
          <form
            className="form-grid"
            id={`${formId}-account`}
            onSubmit={createAccount}
            onChange={() => setDirty(true)}
          >
            <label>
              Источник
              <Select required name="sourceId">
                <option value="">Выберите источник</option>
                {data.sources
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
            </label>
            <label>
              Договор
              <Select required name="leaseId">
                <option value="">Выберите договор</option>
                {overview.leases.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.contractNumber} · {l.unitNumber}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Номер ЛС
              <Input required name="number" maxLength={300} />
            </label>
            <label>
              Внешний ID
              <Input
                required
                name="externalId"
                pattern="[a-zA-Z0-9-]+"
                maxLength={100}
              />
              <small className="field-hint">Латинские буквы, цифры и дефис</small>
            </label>
            <label>
              Действует с
              <Input
                required
                type="date"
                name="validFrom"
                defaultValue={localDay()}
              />
            </label>
          </form>
        </SidePanel>
      )}
      {panel === "source-create" && canManage && (
        <SidePanel
          title="Добавить источник"
          onClose={closePanel}
          busy={busy}
          dirty={dirty}
          footer={
            <Button
              variant="primary"
              type="submit"
              form={`${formId}-source`}
              busy={busy}
            >
              Добавить источник
            </Button>
          }
        >
          <Feedback error={resource.error} />
          <form
            className="form-grid"
            id={`${formId}-source`}
            onSubmit={createSource}
            onChange={() => setDirty(true)}
          >
            <label>
              Название
              <Input name="name" required maxLength={300} />
            </label>
            <label>
              Среда
              <Select name="environment" defaultValue="production">
                <option value="production">Рабочая</option>
                <option value="test">Тестовая</option>
              </Select>
            </label>
          </form>
        </SidePanel>
      )}
      {panel === "link-create" && canManage && (
        <SidePanel
          title="Сопоставить записи"
          onClose={closePanel}
          busy={busy}
          dirty={dirty}
          footer={
            <Button
              variant="primary"
              type="submit"
              form={`${formId}-link`}
              busy={busy}
            >
              Сохранить связь
            </Button>
          }
        >
          <Feedback error={resource.error} />
          <form
            className="form-grid"
            id={`${formId}-link`}
            onSubmit={mapExternal}
            onChange={() => setDirty(true)}
          >
            <label>
              Источник
              <Select name="sourceId" required>
                <option value="">Выберите источник</option>
                {data.sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Тип записи
              <Select
                name="entityType"
                value={mappingKind}
                onChange={(event) => {
                  setMappingKind(event.target.value);
                  setMappingMode(
                    event.target.value === "personal_accounts"
                      ? "master"
                      : "reference",
                  );
                }}
              >
                {Object.entries(entityNames).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Внешний ID
              <Input name="externalId" required maxLength={300} />
            </label>
            <label>
              Запись на сайте
              <Select key={mappingKind} name="localId" required defaultValue="">
                <option value="">Выберите запись</option>
                {(recordsByKind[mappingKind] ?? []).map((row) => (
                  <option key={row.id} value={row.id}>
                    {localLabel(mappingKind, row.id)}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Обновление данных
              <Select
                name="syncMode"
                value={mappingMode}
                disabled={mappingKind === "personal_accounts"}
                onChange={(event) => setMappingMode(event.target.value)}
              >
                <option value="reference">Только связь</option>
                <option value="master">Основной источник</option>
              </Select>
            </label>
          </form>
        </SidePanel>
      )}
      {panel === "source-key" && selectedSource && canManage && (
        <SidePanel
          title={`Подключение: ${selectedSource.name}`}
          onClose={closePanel}
          busy={busy}
        >
          <Feedback error={resource.error} />
          <dl className="billing-invoice-summary">
            <div>
              <dt>Идентификатор источника</dt>
              <dd>{selectedSource.id}</dd>
            </div>
            <div>
              <dt>Среда</dt>
              <dd>
                {selectedSource.environment === "test" ? "Тестовая" : "Рабочая"}
              </dd>
            </div>
            {selectedSource.lastError && (
              <div>
                <dt>Последняя ошибка обмена</dt>
                <dd>{selectedSource.lastError}</dd>
              </div>
            )}
          </dl>
          {secret ? (
            <div className="billing-key-panel">
              <label>
                Новый ключ — сохраните его сейчас
                <Input
                  readOnly
                  value={secret}
                  aria-label="Новый ключ источника"
                />
              </label>
              <Button variant="primary" onClick={closePanel}>
                Ключ сохранён
              </Button>
            </div>
          ) : (
            <div className="billing-key-panel">
              {selectedSource.tokenConfigured && (
                <p>
                  Новый ключ заменит действующий. Обновите подключение в 1С
                  после замены.
                </p>
              )}
              <Button
                variant="primary"
                busy={busy}
                onClick={() =>
                  void run(async () => {
                    const result = await apiRequest<{ token: string }>(
                      `/api/accounting/sources/${selectedSource.id}/token`,
                      { token, method: "POST", body: {} },
                    );
                    setSecret(result.token);
                  }, "Ключ создан.")
                }
              >
                {selectedSource.tokenConfigured
                  ? "Заменить ключ"
                  : "Создать ключ"}
              </Button>
            </div>
          )}
        </SidePanel>
      )}
    </div>
  );
}
