import { Select } from "./index";
import "./comment-audience.css";

type Audience = "internal" | "client";
export function CommentAudience({
  value,
  onChange,
  disabled,
  locale = "ru",
}: {
  value: Audience;
  onChange: (audience: Audience) => void;
  disabled?: boolean;
  locale?: string;
}) {
  return (
    <Select
      className="conversation-audience"
      aria-label={locale === "ru" ? "Кому видно сообщение" : "Message audience"}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as Audience)}
    >
      <option value="internal">
        {locale === "ru" ? "Только сотрудникам" : "Staff only"}
      </option>
      <option value="client">
        {locale === "ru" ? "Арендатору и сотрудникам" : "Tenant and staff"}
      </option>
    </Select>
  );
}
export function CommentAudienceLabel({
  audience,
  locale = "ru",
}: {
  audience: Audience;
  locale?: string;
}) {
  return (
    <span className="conversation-audience-label">
      {audience === "internal"
        ? locale === "ru"
          ? "Сотрудникам"
          : "Staff only"
        : locale === "ru"
          ? "Арендатору"
          : "Tenant"}
    </span>
  );
}
