import { useId, useState } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { apiRequest } from "../../api/client";
import {
  Button,
  Checkbox,
  IconButton,
  Input,
  Select,
  Textarea,
} from "../../ui";
import { SidePanel } from "../../ui/SidePanel";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { ActionIcon, Feedback, Register, useResource } from "./shared";
import {
  ticketCategoryOptions,
  ticketPriorityOptions,
} from "../../projectData";
import type { ServiceTeam } from "../../../../../packages/contracts/src/business-workflows";
import type {
  TicketType,
  TicketTypeInput,
  TicketFieldDefinition,
} from "../../../../../packages/contracts/src/ticket-catalog";
import "./ticket-catalog.css";

const requiredLabels = {
  equipmentId: "Оборудование",
  serviceId: "Услуга",
  initialComment: "Комментарий при создании",
  preferredVisit: "Интервал визита",
} as const;
const pauseLabels = {
  paused: "Приостановлена",
  awaiting_approval: "Согласование",
  awaiting_acceptance: "Приёмка",
  refused: "Отказ исполнителя",
} as const;
const fieldsTypes = {
  text: "Текст",
  number: "Число",
  date: "Дата",
  boolean: "Да / нет",
  choice: "Список",
} as const;

export function DispatchWorkspace() {
  const { session, overview, t } = useWorkspace();
  const [property, setProperty] = useState(overview.properties[0]?.id ?? ""),
    [tab, setTab] = useState("types");
  const [editing, setEditing] = useState<TicketType | "new" | null>(null),
    [editingTeam, setEditingTeam] = useState<ServiceTeam | "new" | null>(null);
  const catalog = useResource<{ items: TicketType[]; configurable?: boolean }>(
    session.token,
    `/api/ticket-types?all=true&propertyId=${encodeURIComponent(property)}`,
    { items: [] },
  );
  const dispatch = useResource<{ teams: ServiceTeam[] }>(
    session.token,
    "/api/dispatch",
    { teams: [] },
  );
  if (!["admin", "manager"].includes(session.user.role)) return null;
  const rows = catalog.data.items.filter((row) => row.propertyId === property),
    teams = dispatch.data.teams.filter((row) => row.propertyId === property);
  const people = overview.team.filter(
    (person) =>
      person.role !== "tenant" &&
      (!person.propertyId || person.propertyId === property),
  );
  return (
    <section className="ticket-catalog-workspace">
      <WorkspaceTabs
        label="Настройка заявок"
        value={tab}
        onChange={setTab}
        items={[
          { id: "types", label: "Типы обращений" },
          { id: "teams", label: "Службы" },
        ]}
      />
      <label className="ticket-catalog-property">
        <span>Объект</span>
        <Select
          value={property}
          onChange={(event) => {
            setProperty(event.target.value);
            setEditing(null);
            setEditingTeam(null);
          }}
        >
          {overview.properties.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </Select>
      </label>
      <Feedback {...catalog} />
      <Feedback {...dispatch} />
      {catalog.data.configurable === false && (
        <p className="notice" role="note">
          У вас нет права «Услуги, материалы и подрядчики» на объект «
          {overview.properties.find((row) => row.id === property)?.name}», поэтому
          типы обращений и службы этого объекта здесь не показываются. У заявок
          типы при этом есть. Право выдаёт администратор.
        </p>
      )}
      {tab === "types" ? (
        <Register
          title="Типы обращений"
          rows={rows}
          searchText={(row) =>
            `${row.title} ${t.ticketCategories[row.baseCategory]}`
          }
          onSelect={setEditing}
          action={
            <IconButton
              label="Добавить тип обращения"
              disabled={!rows.length}
              onClick={() => setEditing("new")}
            >
              <ActionIcon name="plus" />
            </IconButton>
          }
          columns={[
            {
              key: "title",
              label: "Тип",
              render: (row) => <strong>{row.title}</strong>,
            },
            {
              key: "category",
              label: "Группа",
              render: (row) => t.ticketCategories[row.baseCategory],
            },
            {
              key: "team",
              label: "Служба",
              render: (row) =>
                teams.find((team) => team.id === row.teamId)?.name ??
                "Не назначена",
            },
            {
              key: "reaction",
              label: "Реакция",
              render: (row) => `${row.sla.reactionMinutes.medium} мин`,
            },
            {
              key: "paid",
              label: "Оплата",
              render: (row) => (row.paid ? "Платно" : "Без оплаты"),
            },
            {
              key: "active",
              label: "Статус",
              render: (row) =>
                !row.active
                  ? "Отключён"
                  : row.isDefault
                    ? "Основной"
                    : "Доступен",
            },
          ]}
        />
      ) : (
        <Register
          title="Службы"
          rows={teams}
          searchText={(row) => row.name}
          onSelect={setEditingTeam}
          action={
            <IconButton
              label="Добавить службу"
              onClick={() => setEditingTeam("new")}
            >
              <ActionIcon name="plus" />
            </IconButton>
          }
          columns={[
            {
              key: "name",
              label: "Название",
              render: (row) => <strong>{row.name}</strong>,
            },
            {
              key: "members",
              label: "Сотрудники",
              render: (row) =>
                row.memberIds
                  .map(
                    (id) => people.find((person) => person.id === id)?.fullName,
                  )
                  .filter(Boolean)
                  .join(", ") || "Не добавлены",
            },
            {
              key: "active",
              label: "Статус",
              render: (row) => (row.active ? "Активна" : "Отключена"),
            },
          ]}
        />
      )}
      {editing && (
        <TypeEditor
          key={
            typeof editing === "string" ? "new" : editing.id + editing.updatedAt
          }
          type={editing === "new" ? null : editing}
          template={rows[0]}
          propertyId={property}
          teams={teams}
          people={people}
          onClose={() => setEditing(null)}
          onSave={async (body) => {
            const success = await catalog.run(() =>
              apiRequest(
                `/api/ticket-types${editing === "new" ? "" : "/" + editing.id}`,
                { token: session.token, method: "POST", body },
              ),
            );
            if (success) {
              setEditing(null);
              await dispatch.load();
            }
            return success;
          }}
          busy={catalog.busy}
          error={catalog.error}
        />
      )}
      {editingTeam && (
        <TeamEditor
          key={
            typeof editingTeam === "string"
              ? "new"
              : editingTeam.id + editingTeam.updatedAt
          }
          team={editingTeam === "new" ? null : editingTeam}
          propertyId={property}
          people={people}
          busy={dispatch.busy}
          error={dispatch.error}
          onClose={() => setEditingTeam(null)}
          onSave={async (body) => {
            const success = await dispatch.run(() =>
              apiRequest(
                `/api/dispatch/teams${editingTeam === "new" ? "" : "/" + editingTeam.id}`,
                { token: session.token, method: "POST", body },
              ),
            );
            if (success) setEditingTeam(null);
            return success;
          }}
        />
      )}
    </section>
  );
}

function TypeEditor({
  type,
  template,
  propertyId,
  teams,
  people,
  busy,
  error,
  onClose,
  onSave,
}: {
  type: TicketType | null;
  template?: TicketType;
  propertyId: string;
  teams: ServiceTeam[];
  people: { id: string; fullName: string; role: string }[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (body: TicketTypeInput) => Promise<boolean>;
}) {
  const { t } = useWorkspace(),
    formId = useId();
  const initial = (): TicketTypeInput => {
    const source = type ?? template!;
    const { id, version, createdAt, ...value } = structuredClone(source);
    return {
      ...value,
      propertyId,
      ...(type
        ? {}
        : {
            title: "",
            isDefault: false,
            updatedAt: null,
            fields: [],
            checklist: [],
            requiredFields: [],
            teamId: null,
            reviewerId: null,
          }),
    };
  };
  const [draft, setDraft] = useState(initial),
    [original] = useState(() => JSON.stringify(initial()));
  const change = <K extends keyof TicketTypeInput>(
    key: K,
    value: TicketTypeInput[K],
  ) => setDraft((current) => ({ ...current, [key]: value }));
  const updateField = (index: number, next: TicketFieldDefinition) =>
    change(
      "fields",
      draft.fields.map((field, at) => (at === index ? next : field)),
    );
  const newField = () => {
    let index = draft.fields.length + 1;
    while (draft.fields.some((field) => field.key === `field_${index}`))
      index++;
    change("fields", [
      ...draft.fields,
      {
        key: `field_${index}`,
        title: "",
        type: "text",
        required: false,
        maxLength: 1000,
      },
    ]);
  };
  return (
    <SidePanel
      title={type ? type.title : "Новый тип обращения"}
      onClose={onClose}
      dirty={JSON.stringify(draft) !== original}
      busy={busy}
      footer={
        <Button type="submit" form={formId} busy={busy}>
          Сохранить
        </Button>
      }
    >
      <Feedback error={error} />
      <form
        id={formId}
        className="business-form ticket-type-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(draft);
        }}
      >
        <label>
          <span>Название</span>
          <Input
            required
            maxLength={300}
            value={draft.title}
            onChange={(event) => change("title", event.target.value)}
          />
        </label>
        <label>
          <span>Группа</span>
          <Select
            disabled={Boolean(type)}
            value={draft.baseCategory}
            onChange={(event) =>
              change(
                "baseCategory",
                event.target.value as TicketTypeInput["baseCategory"],
              )
            }
          >
            {ticketCategoryOptions.map((category) => (
              <option key={category} value={category}>
                {t.ticketCategories[category]}
              </option>
            ))}
          </Select>
        </label>
        <div className="ticket-type-flags">
          <Checkbox
            checked={draft.active}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                active: event.target.checked,
                isDefault: event.target.checked && current.isDefault,
              }))
            }
          >
            Доступен для создания
          </Checkbox>
          <Checkbox
            checked={draft.isDefault}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                isDefault: event.target.checked,
                active: event.target.checked || current.active,
              }))
            }
          >
            Основной в группе
          </Checkbox>
          <Checkbox
            checked={draft.paid}
            onChange={(event) => change("paid", event.target.checked)}
          >
            Работа требует оплаты
          </Checkbox>
        </div>
        <div className="split-grid">
          <label>
            <span>Служба</span>
            <Select
              value={draft.teamId ?? ""}
              onChange={(event) => change("teamId", event.target.value || null)}
            >
              <option value="">Не назначена</option>
              {teams
                .filter((team) => team.active || team.id === draft.teamId)
                .map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
            </Select>
          </label>
          <label>
            <span>Результат принимает</span>
            <Select
              value={draft.reviewerId ?? ""}
              onChange={(event) =>
                change("reviewerId", event.target.value || null)
              }
            >
              <option value="">Не назначен</option>
              {people
                .filter((person) => ["admin", "manager"].includes(person.role))
                .map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.fullName}
                  </option>
                ))}
            </Select>
          </label>
        </div>
        <fieldset>
          <legend>Сроки по приоритету · минуты, круглосуточно</legend>
          <div className="ticket-sla-policy">
            <span>Приоритет</span>
            <span>Реакция</span>
            <span>Выполнение</span>
            {ticketPriorityOptions.map((priority) => (
              <div className="ticket-sla-policy-row" key={priority}>
                <span>{t.ticketPriorities[priority]}</span>
                {(["reactionMinutes", "completionMinutes"] as const).map(
                  (clock) => (
                    <Input
                      key={clock}
                      aria-label={`${clock === "reactionMinutes" ? "Реакция" : "Выполнение"} · ${t.ticketPriorities[priority]}`}
                      type="number"
                      required
                      min={1}
                      max={525600}
                      value={draft.sla[clock][priority]}
                      onChange={(event) =>
                        change("sla", {
                          ...draft.sla,
                          [clock]: {
                            ...draft.sla[clock],
                            [priority]: Number(event.target.value),
                          },
                        })
                      }
                    />
                  ),
                )}
              </div>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Приостановка отсчёта</legend>
          <div className="ticket-type-flags">
            {Object.entries(pauseLabels).map(([state, title]) => (
              <Checkbox
                key={state}
                checked={draft.sla.pauseStates.includes(
                  state as (typeof draft.sla.pauseStates)[number],
                )}
                onChange={(event) =>
                  change("sla", {
                    ...draft.sla,
                    pauseStates: event.target.checked
                      ? [
                          ...draft.sla.pauseStates,
                          state as (typeof draft.sla.pauseStates)[number],
                        ]
                      : draft.sla.pauseStates.filter(
                          (value) => value !== state,
                        ),
                  })
                }
              >
                {title}
              </Checkbox>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Уведомления о нарушении срока</legend>
          <Checkbox
            checked={draft.sla.escalateReaction}
            onChange={(event) =>
              change("sla", {
                ...draft.sla,
                escalateReaction: event.target.checked,
              })
            }
          >
            Реакция
          </Checkbox>
          <Checkbox
            checked={draft.sla.escalateCompletion}
            onChange={(event) =>
              change("sla", {
                ...draft.sla,
                escalateCompletion: event.target.checked,
              })
            }
          >
            Выполнение
          </Checkbox>
        </fieldset>
        <fieldset>
          <legend>Обязательные сведения</legend>
          <div className="ticket-type-flags">
            {Object.entries(requiredLabels).map(([key, title]) => (
              <Checkbox
                key={key}
                checked={draft.requiredFields.includes(
                  key as (typeof draft.requiredFields)[number],
                )}
                onChange={(event) =>
                  change(
                    "requiredFields",
                    event.target.checked
                      ? [
                          ...draft.requiredFields,
                          key as (typeof draft.requiredFields)[number],
                        ]
                      : draft.requiredFields.filter((value) => value !== key),
                  )
                }
              >
                {title}
              </Checkbox>
            ))}
            <Checkbox
              checked={draft.requireInitialPhoto}
              onChange={(event) =>
                change("requireInitialPhoto", event.target.checked)
              }
            >
              Фото при создании
            </Checkbox>
            <Checkbox
              checked={draft.requireBeforePhoto}
              onChange={(event) =>
                change("requireBeforePhoto", event.target.checked)
              }
            >
              Фото до работ
            </Checkbox>
            <Checkbox
              checked={draft.requireAfterPhoto}
              onChange={(event) =>
                change("requireAfterPhoto", event.target.checked)
              }
            >
              Фото после работ
            </Checkbox>
          </div>
        </fieldset>
        <label>
          <span>Чек-лист · один пункт в строке</span>
          <Textarea
            rows={5}
            value={draft.checklist.join("\n")}
            onChange={(event) =>
              change("checklist", event.target.value.split("\n"))
            }
            onBlur={() =>
              change(
                "checklist",
                draft.checklist.map((line) => line.trim()).filter(Boolean),
              )
            }
          />
        </label>
        <section className="ticket-custom-fields">
          <div className="section-heading">
            <h3>Дополнительные поля</h3>
            <IconButton
              label="Добавить поле"
              disabled={draft.fields.length >= 30}
              onClick={newField}
            >
              <ActionIcon name="plus" />
            </IconButton>
          </div>
          {draft.fields.map((field, index) => (
            <fieldset key={index}>
              <legend>Поле {index + 1}</legend>
              <div className="split-grid">
                <label>
                  <span>Название</span>
                  <Input
                    required
                    maxLength={300}
                    value={field.title}
                    onChange={(event) =>
                      updateField(index, {
                        ...field,
                        title: event.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  <span>Идентификатор</span>
                  <Input
                    required
                    pattern="[a-z][a-z0-9_]{0,47}"
                    maxLength={48}
                    disabled={Boolean(
                      type?.fields.some((old) => old.key === field.key),
                    )}
                    value={field.key}
                    onChange={(event) =>
                      updateField(index, { ...field, key: event.target.value })
                    }
                  />
                </label>
              </div>
              <label>
                <span>Значение</span>
                <Select
                  value={field.type}
                  disabled={Boolean(
                    type?.fields.some((old) => old.key === field.key),
                  )}
                  onChange={(event) => {
                    const common = {
                        key: field.key,
                        title: field.title,
                        required: field.required,
                      },
                      kind = event.target
                        .value as TicketFieldDefinition["type"];
                    updateField(
                      index,
                      kind === "text"
                        ? { ...common, type: kind, maxLength: 1000 }
                        : kind === "number"
                          ? { ...common, type: kind, min: null, max: null }
                          : kind === "choice"
                            ? {
                                ...common,
                                type: kind,
                                options: ["Вариант 1", "Вариант 2"],
                              }
                            : { ...common, type: kind },
                    );
                  }}
                >
                  {Object.entries(fieldsTypes).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </Select>
              </label>
              {field.type === "choice" && (
                <label>
                  <span>Варианты · один в строке</span>
                  <Textarea
                    required
                    rows={3}
                    value={field.options.join("\n")}
                    onChange={(event) =>
                      updateField(index, {
                        ...field,
                        options: event.target.value.split("\n"),
                      })
                    }
                    onBlur={() =>
                      updateField(index, {
                        ...field,
                        options: field.options
                          .map((line) => line.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
              )}
              {field.type === "number" && (
                <div className="split-grid">
                  <label>
                    <span>Минимум</span>
                    <Input
                      type="number"
                      step="any"
                      value={field.min ?? ""}
                      onChange={(event) =>
                        updateField(index, {
                          ...field,
                          min:
                            event.target.value === ""
                              ? null
                              : Number(event.target.value),
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Максимум</span>
                    <Input
                      type="number"
                      step="any"
                      value={field.max ?? ""}
                      onChange={(event) =>
                        updateField(index, {
                          ...field,
                          max:
                            event.target.value === ""
                              ? null
                              : Number(event.target.value),
                        })
                      }
                    />
                  </label>
                </div>
              )}
              <div className="section-heading">
                <Checkbox
                  checked={field.required}
                  onChange={(event) =>
                    updateField(index, {
                      ...field,
                      required: event.target.checked,
                    })
                  }
                >
                  Обязательно
                </Checkbox>
                <IconButton
                  label={`Удалить поле ${index + 1}`}
                  onClick={() =>
                    change(
                      "fields",
                      draft.fields.filter((_, at) => at !== index),
                    )
                  }
                >
                  <ActionIcon name="delete" />
                </IconButton>
              </div>
            </fieldset>
          ))}
        </section>
      </form>
    </SidePanel>
  );
}

function TeamEditor({
  team,
  propertyId,
  people,
  busy,
  error,
  onClose,
  onSave,
}: {
  team: ServiceTeam | null;
  propertyId: string;
  people: { id: string; fullName: string }[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (body: unknown) => Promise<boolean>;
}) {
  const formId = useId(),
    [name, setName] = useState(team?.name ?? ""),
    [members, setMembers] = useState(team?.memberIds ?? []),
    [active, setActive] = useState(team?.active ?? true);
  return (
    <SidePanel
      title={team ? team.name : "Новая служба"}
      onClose={onClose}
      busy={busy}
      dirty={
        name !== (team?.name ?? "") ||
        JSON.stringify(members) !== JSON.stringify(team?.memberIds ?? []) ||
        active !== (team?.active ?? true)
      }
      footer={
        <Button form={formId} type="submit" busy={busy}>
          Сохранить
        </Button>
      }
    >
      <Feedback error={error} />
      <form
        id={formId}
        className="business-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave({
            propertyId,
            name,
            memberIds: members,
            active,
            updatedAt: team?.updatedAt ?? null,
          });
        }}
      >
        <label>
          <span>Название</span>
          <Input
            required
            maxLength={300}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <fieldset>
          <legend>Сотрудники</legend>
          {people.map((person) => (
            <Checkbox
              key={person.id}
              checked={members.includes(person.id)}
              onChange={(event) =>
                setMembers((current) =>
                  event.target.checked
                    ? [...current, person.id]
                    : current.filter((id) => id !== person.id),
                )
              }
            >
              {person.fullName}
            </Checkbox>
          ))}
        </fieldset>
        <Checkbox
          checked={active}
          onChange={(event) => setActive(event.target.checked)}
        >
          Служба активна
        </Checkbox>
      </form>
    </SidePanel>
  );
}
