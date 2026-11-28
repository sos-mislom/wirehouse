import { useState } from "react";
import { Button, Input, Textarea } from "../../ui";
import type { MaintenanceReportItem } from "../../../../../packages/contracts/src/maintenance-progress";

export function MaintenanceTaskChange({
  item,
  busy,
  loading,
  onSave,
  onDirty,
}: {
  item: MaintenanceReportItem;
  busy: boolean;
  loading: boolean;
  onDirty: () => void;
  onSave: (body: {
    updatedAt: string;
    toDate: string | null;
    reason: FormDataEntryValue | null;
    remark: FormDataEntryValue | null;
  }) => Promise<void>;
}) {
  const [baseline, setBaseline] = useState<string | null>(null);
  return (
    <form
      className="form-grid"
      onChange={() => {
        setBaseline((value) => value ?? item.updatedAt);
        onDirty();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void onSave({
          updatedAt: baseline ?? item.updatedAt,
          toDate: data.get("toDate")
            ? new Date(String(data.get("toDate"))).toISOString()
            : null,
          reason: data.get("reason"),
          remark: data.get("remark"),
        });
      }}
    >
      {item.capabilities.reschedule && (
        <label>
          Новый срок
          <Input
            name="toDate"
            type="datetime-local"
            disabled={loading || busy}
          />
        </label>
      )}
      <label>
        Причина
        <Input
          name="reason"
          required
          maxLength={10000}
          disabled={loading || busy}
        />
      </label>
      <label className="form-wide">
        Техническое замечание
        <Textarea name="remark" maxLength={10000} disabled={loading || busy} />
      </label>
      <Button variant="primary" type="submit" busy={busy} disabled={loading}>
        Сохранить изменение
      </Button>
    </form>
  );
}
