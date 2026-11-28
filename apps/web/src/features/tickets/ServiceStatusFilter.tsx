import { useId, useState } from "react";
import { Button, Select } from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { ActionIcon } from "../business/ActionIcon";
import "./service-status-filter.css";

export function ServiceStatusFilter<T extends string>({
  value,
  onChange,
  options,
  label = "Статус заявки",
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  label?: string;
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
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <Button
        className="service-status-filter__chip"
        aria-label={`${label}: ${current}`}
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
          title={label}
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
            aria-label={label}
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
