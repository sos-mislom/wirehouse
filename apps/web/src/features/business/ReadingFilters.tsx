import { useState } from "react";
import { Button, Field, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { ActionIcon } from "./ActionIcon";
import "../tickets/service-status-filter.css";

const reviewOptions = [
  { value: "", label: "Все статусы" },
  { value: "pending", label: "На проверке" },
  { value: "accepted", label: "Принято" },
  { value: "rejected", label: "Отклонено" },
];
const deliveryOptions = [
  { value: "", label: "Любая передача в 1С" },
  { value: "not_transferred", label: "Не передано в 1С" },
  { value: "pending", label: "Ожидает передачи" },
  { value: "failed", label: "Ошибка передачи" },
  { value: "unconfirmed", label: "Нет подтверждения 1С" },
  { value: "transferred", label: "Передано в 1С" },
];
type Selection = { status: string; delivery: string };

export function ReadingFilters({ status, delivery, onChange, showDelivery = true }: Selection & { onChange: (selection: Selection) => void; showDelivery?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Selection>({ status, delivery });
  const current = reviewOptions.find(option => option.value === status)?.label ?? reviewOptions[0].label;
  const label = `Статус показания: ${current}${delivery ? `; ${deliveryOptions.find(option => option.value === delivery)?.label}` : ""}`;
  const reviewSelect = (value: string, change: (value: string) => void, id?: string) => (
    <Select id={id} aria-label="Статус показания" value={value} onChange={event => change(event.target.value)}>
      {reviewOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </Select>
  );
  const deliverySelect = (value: string, change: (value: string) => void, id?: string) => (
    <Select id={id} aria-label="Передача в 1С" value={value} onChange={event => change(event.target.value)}>
      {deliveryOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </Select>
  );
  return <div className="service-status-filter">
    <div className="readings-filter-controls">
      {reviewSelect(status, value => onChange({ status: value, delivery }))}
      {showDelivery && deliverySelect(delivery, value => onChange({ status, delivery: value }))}
    </div>
    <Button className="service-status-filter__chip" aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { setDraft({ status, delivery }); setOpen(true); }}>
      <span>{current}</span><ActionIcon name="filter" />
    </Button>
    {open && <SidePanel title="Фильтры показаний" placement="bottom" onClose={() => setOpen(false)}
      footer={<Button variant="primary" className="service-status-filter__apply" onClick={() => { onChange(draft); setOpen(false); }}>Применить</Button>}>
      <div className="readings-filter-fields">
        <Field label="Статус показания">{props => reviewSelect(draft.status, value => setDraft(previous => ({ ...previous, status: value })), props.id)}</Field>
        {showDelivery && <Field label="Передача в 1С">{props => deliverySelect(draft.delivery, value => setDraft(previous => ({ ...previous, delivery: value })), props.id)}</Field>}
      </div>
    </SidePanel>}
  </div>;
}
