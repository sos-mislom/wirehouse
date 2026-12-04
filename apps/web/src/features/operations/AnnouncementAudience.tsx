import { DismissibleMessage } from "../../ui";
import { useEffect, useState, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type {
  AnnouncementPreview,
  AnnouncementFilters,
} from "../../../../../packages/contracts/src/announcements";
import { apiRequest } from "../../api/client";
import { Button, Checkbox } from "../../ui";
import "./announcement-audience.css";

type Options = {
  buildings: { id: string; name: string }[];
  users: { id: string; fullName: string; role: string }[];
};
const roles = {
  admin: "Администраторы",
  manager: "Менеджеры",
  worker: "Исполнители",
  tenant: "Арендаторы",
  owner: "Собственники",
};
export function AnnouncementAudience({
  token,
  draft,
  setDraft,
  busy = false,
}: {
  token: string;
  draft: Record<string, any>;
  setDraft: Dispatch<SetStateAction<Record<string, any> | null>>;
  busy?: boolean;
}) {
  const [options, setOptions] = useState<Options>({ buildings: [], users: [] });
  const [preview, setPreview] = useState<AnnouncementPreview>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const filters: AnnouncementFilters = draft.filters ?? {
    buildingIds: [],
    roles: [],
    userIds: [],
  };
  const body = {
    propertyId: draft.propertyId,
    name: draft.name,
    content: draft.content ?? "",
    audience: draft.audience ?? "all",
    tone: draft.tone ?? "info",
    expiresAt: draft.expiresAt || null,
    filters,
  };
  const material = JSON.stringify(body);
  const activeMaterial = useRef(material);
  activeMaterial.current = material;
  useEffect(() => {
    const abort = new AbortController();
    setOptions({ buildings: [], users: [] });
    if (draft.propertyId)
      void apiRequest<Options>(
        `/api/announcements/options?propertyId=${encodeURIComponent(draft.propertyId)}`,
        { token, signal: abort.signal },
      )
        .then(setOptions)
        .catch((e) => {
          if (!abort.signal.aborted) setError((e as Error).message);
        });
    return () => abort.abort();
  }, [token, draft.propertyId]);
  useEffect(() => {
    setPreview(undefined);
    setDraft((current) =>
      current
        ? { ...current, sendNow: false, previewHash: undefined }
        : current,
    );
  }, [material, setDraft]);
  const toggle = (
    key: keyof AnnouncementFilters,
    value: string,
    checked: boolean,
  ) =>
    setDraft((current) =>
      current
        ? {
            ...current,
            filters: {
              ...filters,
              [key]: checked
                ? [...filters[key], value]
                : filters[key].filter((id) => id !== value),
            },
          }
        : current,
    );
  const checkRecipients = async () => {
    if (loading || busy) return;
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<AnnouncementPreview>(
        "/api/announcements/preview",
        { token, method: "POST", body: JSON.parse(material) },
      );
      if (activeMaterial.current !== material) return;
      setPreview(result);
      setDraft((current) =>
        current
          ? { ...current, previewHash: result.hash, sendNow: false }
          : current,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  return (
    <section
      className="announcement-audience form-wide"
      aria-label="Получатели объявления"
    >
      <h3>Получатели</h3>
      <p className="field-hint">
        Пустой фильтр охватывает весь объект. Выбранные условия применяются
        вместе.
      </p>
      {options.buildings.length > 0 && (
        <fieldset>
          <legend>Строения</legend>
          <div className="announcement-audience__choices">
            {options.buildings.map((b) => (
              <Checkbox
                key={b.id}
                checked={filters.buildingIds.includes(b.id)}
                onChange={(e) => toggle("buildingIds", b.id, e.target.checked)}
              >
                {b.name}
              </Checkbox>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend>Роли</legend>
        <div className="announcement-audience__choices">
          {Object.entries(roles).map(([id, label]) => (
            <Checkbox
              key={id}
              checked={filters.roles.includes(
                id as AnnouncementFilters["roles"][number],
              )}
              onChange={(e) => toggle("roles", id, e.target.checked)}
            >
              {label}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Отдельные пользователи</legend>
        <div className="announcement-audience__people">
          {options.users.map((u) => (
            <Checkbox
              key={u.id}
              checked={filters.userIds.includes(u.id)}
              onChange={(e) => toggle("userIds", u.id, e.target.checked)}
            >
              {u.fullName}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <Button
        type="button"
        variant="secondary"
        disabled={loading || busy}
        onClick={() => void checkRecipients()}
      >
        {loading ? "Проверяем…" : "Проверить получателей"}
      </Button>
      {error && (
        <DismissibleMessage message={error} className="notice notice--error" role="alert" />
      )}
      {preview && (
        <div className="announcement-audience__preview" role="status">
          <strong>Получателей: {preview.count}</strong>
          <p className="field-hint">Автор не получает собственную рассылку.</p>
          {preview.count > 0 && (
            <ul>
              {preview.recipients.map((u) => (
                <li key={u.id}>{u.fullName}</li>
              ))}
            </ul>
          )}
          {preview.truncated && (
            <p className="field-hint">Показаны первые 200 получателей.</p>
          )}
          <Checkbox
            disabled={!preview.count || busy}
            checked={draft.sendNow === true}
            onChange={(e) =>
              setDraft((current) =>
                current ? { ...current, sendNow: e.target.checked } : current,
              )
            }
          >
            Опубликовать и отправить при сохранении
          </Checkbox>
        </div>
      )}
    </section>
  );
}
