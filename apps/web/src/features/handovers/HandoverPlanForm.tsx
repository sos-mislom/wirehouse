import { useState, type FormEvent } from "react";
import { useWorkspace } from "../../app/WorkspaceContext";
import { useLiveQuery } from "../../realtime/RealtimeContext";
import { Button, Checkbox, Input, Select, Textarea } from "../../ui";
import { Feedback } from "../business/shared";
import { field, inputTime, type Inspection } from "./model";

export function useCandidates(token: string, unitId: string, leaseId: string) {
  const query = new URLSearchParams({ unitId, leaseId });
  return useLiveQuery(
    token,
    `/api/handovers/candidates?${query}`,
    {
      items: [] as {
        id: string;
        name: string;
        participant: boolean;
        responsible: boolean;
      }[],
    },
    { enabled: Boolean(unitId && leaseId) },
  );
}

export function HandoverPlanForm({
  item,
  busy,
  onSave,
}: {
  item?: Inspection;
  busy: boolean;
  onSave: (body: object) => Promise<boolean>;
}) {
  const { session, overview } = useWorkspace();
  const [leaseId, setLeaseId] = useState(item?.leaseId ?? "");
  const lease = overview.leases.find((row) => row.id === leaseId);
  const unitId = item?.unitId ?? lease?.unitId ?? "";
  const candidates = useCandidates(session.token, unitId, leaseId);
  const [requestId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const participantIds = form.getAll("participant").map(String);
    const checklist = field(form, "checklist")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!participantIds.length) {
      setError("Выберите хотя бы одного участника.");
      return;
    }
    if (
      !item &&
      (!checklist.length ||
        checklist.length > 100 ||
        checklist.some((line) => line.length > 300))
    ) {
      setError(
        "Добавьте от 1 до 100 пунктов осмотра, до 300 символов в каждом.",
      );
      return;
    }
    setError("");
    const common = {
      title: field(form, "title"),
      plannedAt: new Date(field(form, "plannedAt")).toISOString(),
      participantIds,
    };
    void onSave(
      item
        ? { ...common, reason: field(form, "reason") }
        : {
            ...common,
            requestId,
            leaseId,
            unitId,
            checklist: checklist.map((label) => ({ label, required: true })),
          },
    );
  }
  return (
    <form className="handover-form" onSubmit={submit}>
      <label>
        Договор и помещение
        <Select
          value={leaseId}
          required
          disabled={Boolean(item)}
          onChange={(e) => setLeaseId(e.target.value)}
        >
          <option value="">Выберите договор</option>
          {overview.leases.map((row) => (
            <option key={row.id} value={row.id}>
              {row.contractNumber} · {row.tenantName} · {row.propertyName} ·{" "}
              {row.unitNumber}
            </option>
          ))}
          {item && !lease && (
            <option value={item.leaseId}>Договор осмотра</option>
          )}
        </Select>
      </label>
      <label>
        Название осмотра
        <Input
          required
          maxLength={300}
          name="title"
          defaultValue={item?.title}
        />
      </label>
      <label>
        Дата и время
        <Input
          required
          type="datetime-local"
          name="plannedAt"
          defaultValue={item ? inputTime(item.plannedAt) : undefined}
        />
      </label>
      {leaseId && (
        <fieldset key={leaseId}>
          <legend>Участники</legend>
          <Feedback
            error={candidates.error}
            loading={candidates.loading && !candidates.hasData}
          />
          {candidates.data.items
            .filter((row) => row.participant)
            .map((row) => (
              <Checkbox
                key={row.id}
                name="participant"
                value={row.id}
                defaultChecked={
                  item
                    ? item.participantIds.includes(row.id)
                    : row.id === session.user.id
                }
              >
                {row.name}
              </Checkbox>
            ))}
        </fieldset>
      )}
      {item ? (
        <label>
          Причина изменения
          <Input required name="reason" maxLength={4000} />
        </label>
      ) : (
        <label>
          Пункты осмотра, каждый с новой строки
          <Textarea
            name="checklist"
            required
            rows={3}
            defaultValue={
              "Состояние помещения\nЭлектроснабжение\nДвери и замки"
            }
          />
        </label>
      )}
      <Feedback error={error} />
      <Button
        type="submit"
        variant="primary"
        busy={busy}
        disabled={!leaseId || !candidates.hasData || !!candidates.error}
      >
        {item ? "Сохранить изменения" : "Назначить осмотр"}
      </Button>
    </form>
  );
}
