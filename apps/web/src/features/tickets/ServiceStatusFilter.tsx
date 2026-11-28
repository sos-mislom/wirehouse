import { useId, useState } from "react";
import { Button, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { ActionIcon } from "../business/ActionIcon";
import type { TicketFilter } from "../../shared/types";
import "./service-status-filter.css";

export function ServiceStatusFilter({
  value,
  onChange,
  options,
}: {
  value: TicketFilter;
  onChange: (value: TicketFilter) => void;
  options: { value: TicketFilter; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const group = useId();
  const current =
    options.find((option) => option.value === value)?.label ?? options[0].label;
  return (
    <div className="service-status-filter">
      <Select
        className="service-status-filter__desktop"
        aria-label="Статус заявки"
        value={value}
        onChange={(event) => onChange(event.target.value as TicketFilter)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <Button
        className="service-status-filter__chip"
        aria-label={`Статус заявки: ${current}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setDraft(value);
          setOpen(true);
        }}
      >
        <span>{current}</span>
        <ActionIcon name="filter" />
      </Button>
      {open && (
        <SidePanel
          title="Статус заявки"
          placement="bottom"
          onClose={() => setOpen(false)}
          footer={
            <Button
              className="service-status-filter__apply"
              variant="primary"
              onClick={() => {
                onChange(draft);
                setOpen(false);
              }}
            >
              Применить
            </Button>
          }
        >
          <div
            className="service-status-filter__options"
            role="radiogroup"
            aria-label="Статус заявки"
          >
            {options.map((option) => (
              <label key={option.value}>
                <span>{option.label}</span>
                <input
                  type="radio"
                  name={group}
                  value={option.value}
                  checked={draft === option.value}
                  onChange={() => setDraft(option.value)}
                />
              </label>
            ))}
          </div>
        </SidePanel>
      )}
    </div>
  );
}
