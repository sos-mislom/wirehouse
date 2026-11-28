import { useState } from "react";
import type { WorkPayment } from "../../../../../packages/contracts/src/business-workflows";
import { Button, Textarea, IconButton } from "../../ui";
import { ActionIcon } from "./ActionIcon";
import { money } from "./shared";

export const workDateTime = (value: string) =>
  new Date(value).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
  });

const labels = {
  unconfirmed: "Не подтверждена",
  confirmed: "Подтверждена",
  previous_terms: "Подтверждены предыдущие условия",
  revoked: "Подтверждение отменено",
};

export function TicketWorkPayment({
  payment,
  canConfirm,
  approved,
  busy,
  onConfirm,
}: {
  payment: WorkPayment;
  canConfirm: boolean;
  approved: boolean;
  busy: boolean;
  onConfirm: (
    action: "confirm_payment" | "revoke_payment",
    reason: string,
  ) => Promise<boolean>;
}) {
  const [action, setAction] = useState<
    "confirm_payment" | "revoke_payment" | null
  >(null);
  const receipt = payment.confirmation;
  return (
    <section className="ticket-work-payment">
      <div className="register-heading">
        <h3>Подтверждение оплаты</h3>
        <span>{labels[payment.status]}</span>
      </div>
      {receipt && (
        <dl className="business-stats">
          <div>
            <dt>Сумма</dt>
            <dd>{money(receipt.amount)}</dd>
          </div>
          <div>
            <dt>Подтвердил</dt>
            <dd>
              {receipt.confirmedByName ?? "Сотрудник"} ·{" "}
              {workDateTime(receipt.confirmedAt)}
            </dd>
          </div>
          <div>
            <dt>Основание</dt>
            <dd>{receipt.reference}</dd>
          </div>
          {receipt.revokedAt && (
            <div>
              <dt>Отмена</dt>
              <dd>
                {receipt.revokedByName ?? "Сотрудник"} ·{" "}
                {workDateTime(receipt.revokedAt)} · {receipt.revocationReason}
              </dd>
            </div>
          )}
        </dl>
      )}
      {canConfirm && !action && (
        <div className="mvp-actions">
          {approved && payment.status !== "confirmed" && (
            <Button busy={busy} onClick={() => setAction("confirm_payment")}>
              Подтвердить оплату
            </Button>
          )}
          {["confirmed", "previous_terms"].includes(payment.status) && (
            <Button busy={busy} onClick={() => setAction("revoke_payment")}>
              Отменить подтверждение
            </Button>
          )}
        </div>
      )}
      {canConfirm && action && (
        <form
          className="form-grid"
          onSubmit={async (event) => {
            event.preventDefault();
            const reason = String(
              new FormData(event.currentTarget).get("reference") ?? "",
            ).trim();
            if (!reason) return;
            if (await onConfirm(action, reason)) setAction(null);
          }}
        >
          <label>
            {action === "confirm_payment"
              ? "Основание оплаты"
              : "Причина отмены"}
            <Textarea name="reference" required maxLength={10000} />
          </label>
          <div className="form-actions">
            <Button type="submit" variant="primary" busy={busy}>
              {action === "confirm_payment"
                ? "Подтвердить оплату"
                : "Отменить подтверждение"}
            </Button>
            <IconButton label="Отмена" onClick={() => setAction(null)}>
              <ActionIcon name="close" />
            </IconButton>
          </div>
        </form>
      )}
    </section>
  );
}
