import type { TicketFieldDefinition } from "../../../../../packages/contracts/src/ticket-catalog";
import { Checkbox, Input, Select } from "../../ui";
export type TicketFieldValues = Record<
  string,
  string | number | boolean | null
>;
export function CustomTicketFields({
  definitions,
  values,
  onChange,
  readOnly = false,
}: {
  definitions: TicketFieldDefinition[];
  values: TicketFieldValues;
  onChange?: (values: TicketFieldValues) => void;
  readOnly?: boolean;
}) {
  return (
    <>
      {definitions.map((field) => {
        const value = values[field.key],
          change = (next: string | number | boolean | null) =>
            onChange?.({ ...values, [field.key]: next });
        if (readOnly)
          return (
            <div key={field.key}>
              <dt>{field.title}</dt>
              <dd>
                {typeof value === "boolean"
                  ? value
                    ? "Да"
                    : "Нет"
                  : value === null || value === undefined || value === ""
                    ? "—"
                    : String(value)}
              </dd>
            </div>
          );
        if (field.type === "boolean")
          return (
            <Checkbox
              key={field.key}
              aria-label={field.title}
              checked={value === true}
              onChange={(event) => change(event.target.checked)}
            >
              {field.title}
              {field.required ? " *" : ""}
            </Checkbox>
          );
        return (
          <label key={field.key}>
            <span>
              {field.title}
              {field.required ? " *" : ""}
            </span>
            {field.type === "choice" ? (
              <Select
                aria-label={field.title}
                required={field.required}
                value={String(value ?? "")}
                onChange={(event) => change(event.target.value)}
              >
                <option value="">Выберите</option>
                {field.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                type={
                  field.type === "number"
                    ? "number"
                    : field.type === "date"
                      ? "date"
                      : "text"
                }
                required={field.required}
                step={field.type === "number" ? "any" : undefined}
                min={
                  field.type === "number" ? (field.min ?? undefined) : undefined
                }
                max={
                  field.type === "number" ? (field.max ?? undefined) : undefined
                }
                maxLength={field.type === "text" ? field.maxLength : undefined}
                value={String(value ?? "")}
                onChange={(event) =>
                  change(
                    field.type === "number" && event.target.value !== ""
                      ? Number(event.target.value)
                      : event.target.value,
                  )
                }
              />
            )}
          </label>
        );
      })}
    </>
  );
}
