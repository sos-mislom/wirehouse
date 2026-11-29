import { useId, useState, type FormEvent } from "react";
import type { AccountingSource } from "../../../../../packages/contracts/src/accounting";
import type { IntegrationCircuit, IntegrationReport, IntegrationService } from "../../../../../packages/contracts/src/integration-operations";
import { apiRequest } from "../../api/client";
import { Badge, Button, IconButton, Input, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { ActionIcon, Feedback, Register, useResource } from "./shared";
import { IntegrationReportDetails } from "./IntegrationReportDetails";
import "./integration-operations.css";

type Data = { reports: IntegrationReport[]; circuits: IntegrationCircuit[]; native: { sourceId: string; due: boolean; circuit: IntegrationCircuit }[] };
const initial: Data = { reports: [], circuits: [], native: [] };
const services: Record<IntegrationService, string> = { one_c: "Обмен с 1С", push: "Push", telegram: "Telegram", vk: "VK", whatsapp: "WhatsApp", smtp: "Электронная почта", sms: "SMS", file_scanner: "Проверка файлов" };
const reportName = (item: IntegrationReport) => item.kind === "bootstrap" ? "Проверка сопоставлений" : "Сверка с 1С";
const stamp = (value: string) => new Date(value).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const issueCount = (report: IntegrationReport) => Number(report.report.issueCount ?? 0);

export function IntegrationOperations({ token, sources }: { token: string; sources: AccountingSource[] }) {
  const [sourceId, setSourceId] = useState("");
  const [tab, setTab] = useState("reports");
  const [selected, setSelected] = useState<IntegrationReport | null>(null);
  const [circuit, setCircuit] = useState<IntegrationCircuit | null>(null);
  const [dirty, setDirty] = useState(false);
  const formId = useId();
  const resource = useResource(token, "/api/accounting/operations" + (sourceId ? "?sourceId=" + sourceId : ""), initial);
  const sourceName = (id: string | null) => sources.find(source => source.id === id)?.name ?? "Все источники";
  const circuits = [...resource.data.circuits, ...resource.data.native.filter(item => !resource.data.circuits.some(row => row.id === item.circuit.id)).map(item => item.circuit)];
  const title = (row: IntegrationCircuit) => row.service === "one_c" ? sourceName(row.sourceId) : services[row.service];
  const changed = () => setDirty(true);
  async function saveCircuit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!circuit) return;
    const form = new FormData(event.currentTarget);
    const saved = await resource.run(() => apiRequest("/api/accounting/circuits", { token, method: "PUT", body: {
      service: circuit.service, scopeKey: circuit.scopeKey, sourceId: circuit.sourceId, version: circuit.version,
      failureThreshold: Number(form.get("threshold")), timeoutMs: Math.round(Number(form.get("timeout")) * 1000),
      resetAfterMs: Math.round(Number(form.get("retry")) * 1000), heartbeatTimeoutMs: circuit.service === "one_c" ? Math.round(Number(form.get("heartbeat")) * 1000) : circuit.heartbeatTimeoutMs,
    } }), "Настройки подключения сохранены");
    if (saved) { setDirty(false); setCircuit(null); }
  }
  function addCircuit() {
    setDirty(false);
    const service = (Object.keys(services) as IntegrationService[]).find(item => item !== "one_c" && !circuits.some(row => row.service === item && row.scopeKey === "default")) ?? "push";
    setCircuit(circuits.find(row => row.service === service && row.scopeKey === "default") ?? { id: service + ":default", service, scopeKey: "default", sourceId: null, version: 0, state: "closed", failureCount: 0, failureThreshold: 3, resetAfterMs: 60000, timeoutMs: 10000, heartbeatTimeoutMs: 180000, updatedAt: new Date().toISOString() });
  }
  return <div className="business-stack integration-operations">
    <WorkspaceTabs label="Контроль подключений" items={[{ id: "reports", label: "Сверка" }, { id: "circuits", label: "Подключения" }]} value={tab} onChange={setTab} />
    <div className="integration-controls">
      <label>Источник<Select aria-label="Источник" value={sourceId} onChange={event => setSourceId(event.target.value)}><option value="">Все источники</option>{sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</Select></label>
      <div className="mvp-actions">
        <IconButton label="Обновить контроль обмена" busy={resource.refreshing} onClick={() => void resource.load()}><ActionIcon name="refresh" /></IconButton>
        {tab === "reports" ? <IconButton label="Проверить сопоставления и доступ" disabled={!sourceId || resource.busy} onClick={() => void resource.run(() => apiRequest(`/api/accounting/sources/${sourceId}/bootstrap-check`, { token, method: "POST", body: { runId: crypto.randomUUID() } }), "Проверка сопоставлений выполнена")}><ActionIcon name="check" /></IconButton>
          : <IconButton label="Настроить внешнее подключение" onClick={addCircuit}><ActionIcon name="plus" /></IconButton>}
      </div>
    </div>
    <Feedback {...resource} />
    {tab === "reports" ? <Register title="Отчёты сверки" exportOptions={{token,kind:'integration',filters:{sourceId}}} rows={resource.data.reports} loading={resource.loading} searchText={row => `${sourceName(row.sourceId)} ${reportName(row)}`} onSelect={setSelected} selectedId={selected?.id} empty="Отчётов сверки пока нет." columns={[
      { key: "source", label: "Источник", render: row => <strong>{sourceName(row.sourceId)}</strong> },
      { key: "kind", label: "Проверка", render: reportName },
      { key: "date", label: "Время", render: row => stamp(row.createdAt) },
      { key: "result", label: "Результат", render: row => <Badge tone={row.status === "ok" ? "success" : "warning"}>{row.status === "ok" ? "Совпадает" : `${issueCount(row)} расхождений`}</Badge> },
    ]} /> : <Register title="Состояние подключений" rows={circuits} loading={resource.loading} searchText={row => `${title(row)} ${sourceName(row.sourceId)}`} onSelect={row => { setDirty(false); setCircuit(row); }} empty="Внешние подключения ещё не проверялись." columns={[
      { key: "service", label: "Подключение", render: row => <strong>{title(row)}</strong> },
      { key: "state", label: "Состояние", render: row => <Badge tone={row.state === "closed" ? row.lastSuccessAt ? "success" : "neutral" : "warning"}>{row.state === "open" ? "Пауза после сбоев" : row.state === "half_open" ? "Пробное подключение" : row.lastSuccessAt ? "Доступно" : "Нет проверки"}</Badge> },
      { key: "failures", label: "Сбоев подряд", render: row => `${row.failureCount} из ${row.failureThreshold}` },
      { key: "retry", label: "Следующая проба", render: row => row.nextProbeAt ? stamp(row.nextProbeAt) : "—", optional: true },
    ]} />}
    {selected && <IntegrationReportDetails token={token} report={selected} sourceName={sourceName(selected.sourceId)} onClose={() => setSelected(null)} />}
    {circuit && <SidePanel title={title(circuit)} onClose={() => setCircuit(null)} busy={resource.busy} dirty={dirty} footer={<Button variant="primary" type="submit" form={formId} busy={resource.busy}>Сохранить</Button>}>
      <form key={`${circuit.service}:${circuit.scopeKey}:${circuit.version}`} id={formId} className="form-grid" onChange={changed} onSubmit={saveCircuit}>
        {circuit.version === 0 && circuit.service !== "one_c" && <label className="form-grid__full">Сервис<Select aria-label="Сервис" value={circuit.service} onChange={event => { const service = event.target.value as IntegrationService; const saved = circuits.find(row => row.service === service && row.scopeKey === "default"); setCircuit(saved ?? { ...circuit, id: service + ":default", service }); }}>{Object.entries(services).filter(([key]) => key !== "one_c").map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></label>}
        <label>Сбоев до паузы<Input name="threshold" type="number" min={1} max={20} required defaultValue={circuit.failureThreshold} /></label>
        <label>Ожидание ответа, с<Input name="timeout" type="number" min={0.1} max={120} step={0.1} required defaultValue={circuit.timeoutMs / 1000} /></label>
        <label>Пауза перед пробой, с<Input name="retry" type="number" min={1} max={3600} required defaultValue={circuit.resetAfterMs / 1000} /></label>
        {circuit.service === "one_c" && <label>Без связи с 1С, с<Input name="heartbeat" type="number" min={1} max={3600} required defaultValue={circuit.heartbeatTimeoutMs / 1000} /></label>}
      </form>
      <Feedback error={resource.error} />
    </SidePanel>}
  </div>;
}
