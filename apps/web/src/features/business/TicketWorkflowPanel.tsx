import { useState, type ReactNode } from "react";
import type {
  TicketWorkflow,
  TicketDecision,
  EntityDocument,
  TicketTermsInput,
  WorkPayment,
  WorkContact,
} from "../../../../../packages/contracts/src/business-workflows";
import type { AccountingWorkspace } from "../../../../../packages/contracts/src/accounting";
import type { TicketRoutingOptions } from "../../../../../packages/contracts/src/ticket-routing";
import { useWorkspace } from "../../app/WorkspaceContext";
import { ApiError, apiRequest } from "../../api/client";
import { Button, Input, Textarea } from "../../ui";
import {
  Feedback,
  downloadDocument,
  money,
  uploadDocument,
  useResource,
} from "./shared";
import { TicketWorkTerms } from "./TicketWorkTerms";
import { TicketRequirementsEditor } from "./TicketRequirementsEditor";
import { TicketWorkPhotos } from "./TicketWorkPhotos";
import { FileTransferProgress, useFileTransfer } from "../../ui/FileTransferProgress";
import { sessionIdentity } from "../../platform/session-identity";
import { TicketWorkPayment, workDateTime } from "./TicketWorkPayment";
const actions: Record<string, string> = {
  acknowledge:"Получение подтверждено",
  terms: "Условия изменены",
  estimate_submitted: "Смета передана на согласование",
  approve: "Стоимость согласована",
  decline: "Стоимость отклонена",
  start: "Работа начата",
  pause: "Работа приостановлена",
  resume: "Работа продолжена",
  submit: "Результат передан на приёмку",
  accept: "Результат принят",
  return: "Возвращено в работу",
  close: "Заявка закрыта",
  refuse: "Исполнитель отказался от задания",
  confirm_payment: "Оплата подтверждена",
  revoke_payment: "Подтверждение оплаты отменено",
};
export type TicketWorkflowSection =
  "all" | "work" | "conditions" | "photos" | "history" | "contacts";

export function useTicketWorkflowModel(ticketId: string) {
  const { session, tickets, refreshWorkspace } = useWorkspace(),
    { token, user } = session,
    ticket = tickets.find((t) => t.id === ticketId);
  const uploadScope = `${sessionIdentity(token)}/${ticketId}`;
  const photoTransfer = useFileTransfer(uploadScope);
  const [retryPhoto, setRetryPhoto] = useState<{scope:string;file:File;phase:string}|null>(null);
  const resource = useResource<{
    item: (Omit<TicketWorkflow, "amount"> & { amount: number | null }) | null;
    routing: TicketRoutingOptions | null;
    payment: WorkPayment | null;
    execution: { startedAt: string | null; completedAt: string | null };
    location?: { building: string | null };
    accountNumber?: string | null;
    contacts: WorkContact[];
    capabilities: {
      planWork: boolean;
      approve: boolean;
      accept: boolean;
      execute: boolean;
      terms: boolean;
      payment: boolean;
    };
    decisions: TicketDecision[];
  }>(token, `/api/tickets/${ticketId}/workflow`, {
    item: null,
    routing: null,
    payment: null,
    execution: { startedAt: null, completedAt: null },
    contacts: [],
    decisions: [],
    capabilities: {
      planWork: false,
      approve: false,
      accept: false,
      execute: false,
      terms: false,
      payment: false,
    },
  });
  const accounts = useResource<AccountingWorkspace>(token, "/api/accounting", {
      sources: [],
      accounts: [],
      statements: [],
      links: [],
    }),
    docs = useResource<{ items: EntityDocument[] }>(
      token,
      `/api/documents?entityType=tickets&entityId=${ticketId}`,
      { items: [] },
    );
  const [termsRevision, setTermsRevision] = useState(0);
  const [reasonAction, setReasonAction] = useState(""),
    w = resource.data.item;
  const execute = (action: string, reason = "") =>
    resource.run(async () => {
      try {
        await apiRequest(`/api/tickets/${ticketId}/workflow/decision`, {
          token,
          method: "POST",
          body: { action, reason, updatedAt: w!.updatedAt },
        });
      } catch (error) {
        if (error instanceof ApiError && [403, 404].includes(error.status))
          throw new Error(
            "Задание больше недоступно: возможно, изменился исполнитель или доступ. Обновите список заданий.",
          );
        throw error;
      }
      setReasonAction("");
      await refreshWorkspace();
    }, actions[action]);
  const terms = async (body: TicketTermsInput) => {
    const saved = await resource.run(async () => {
      try {
        await apiRequest(`/api/tickets/${ticketId}/workflow/terms`, {
          token,
          method: "POST",
          body,
        });
      } catch (error) {
        // Keep the user's draft, but load current terms so a version conflict
        // can be resolved explicitly without reloading the entire page.
        await resource.load();
        throw error;
      }
      await refreshWorkspace();
    }, "Условия сохранены. Предыдущее согласование больше не действует.");
    if (saved) setTermsRevision((v) => v + 1);
  };
  const upload = (file: File, phase: string) => {
    setRetryPhoto({scope:uploadScope,file,phase});
    void resource.run(async () => {
      await photoTransfer.track((progress) => uploadDocument(
        token,
        file,
        [{ entityType: "tickets", entityId: ticketId, phase }],
        "photo",
        progress,
      ));
      // Keep the preview until the refreshed list shows the stored photo.
      await docs.load();
      setRetryPhoto(null);
    }, "Фотография прикреплена");
  };
  const worker = resource.data.capabilities.execute,
    review = resource.data.capabilities.accept;
  return {
    ticketId,
    token,
    user,
    ticket,
    resource,
    accounts,
    docs,
    termsRevision,
    reasonAction,
    setReasonAction,
    w,
    execute,
    terms,
    upload,
    photoTransfer,
    pendingPhoto: retryPhoto?.scope === uploadScope ? retryPhoto : null,
    retryUpload: () => { if(retryPhoto?.scope===uploadScope)upload(retryPhoto.file,retryPhoto.phase); },
    worker,
    review,
    refreshWorkspace,
  };
}

type WorkflowModel = ReturnType<typeof useTicketWorkflowModel>;

export function TicketWorkflowPanel({
  ticketId,
  section = "all",
}: {
  ticketId: string;
  section?: TicketWorkflowSection;
}) {
  const model = useTicketWorkflowModel(ticketId);
  return <TicketWorkflowView model={model} section={section} />;
}

export function TicketWorkflowView({
  model,
  section,
  workFooter,
  workDescription,
  onOpenDiscussion,
}: {
  model: WorkflowModel;
  section: TicketWorkflowSection;
  workFooter?: ReactNode;
  workDescription?: ReactNode;
  onOpenDiscussion?: () => void;
}) {
  const {
    ticketId,
    token,
    user,
    ticket,
    resource,
    accounts,
    docs,
    termsRevision,
    reasonAction,
    setReasonAction,
    w,
    execute,
    terms,
    upload,
    photoTransfer,
    pendingPhoto,
    retryUpload,
    worker,
    review,
    refreshWorkspace,
  } = model;
  const [confirmClose, setConfirmClose] = useState(false);
  // The server refuses a hand-over while required items are open; say so
  // before the tap instead of after it.
  // Same rule as the server's proof(): an image linked as "before" photo of
  // the current terms version.
  const beforePhotoMissing = Boolean(
    w?.requireBeforePhoto &&
      !docs.loading &&
      !docs.data.items.some(
        (doc) =>
          doc.mimeType?.startsWith("image/") &&
          doc.links.some(
            (link) =>
              link.entityType === "tickets" &&
              link.entityId === ticketId &&
              link.phase === "before" &&
              link.revision === w.termsVersion,
          ),
      ),
  );
  const checklistLeft = (ticket?.checklistItems ?? []).filter(
    (item) => item.required && !item.completed,
  ).length;
  const shows = (value: TicketWorkflowSection) =>
    section === "all" || section === value;
  const awaitingReview = w?.state === "awaiting_acceptance";
  const waitingForReviewer = awaitingReview && !review && user.role === "tenant";
  const reasonForm = reasonAction ? (
    <form
      className="form-grid"
      onSubmit={(e) => {
        e.preventDefault();
        execute(
          reasonAction,
          String(new FormData(e.currentTarget).get("reason")),
        );
      }}
    >
      <label>
        Причина
        <Textarea name="reason" required maxLength={10000} />
      </label>
      <div className="mvp-actions">
        <Button
          variant="primary"
          type="submit"
          busy={resource.busy}
        >
          {reasonAction === "refuse"
            ? "Подтвердить отказ"
            : reasonAction === "return"
              ? "Вернуть в работу"
              : reasonAction === "pause"
                ? "Приостановить работу"
                : "Отклонить стоимость"}
        </Button>
        <Button onClick={() => setReasonAction("")}>Отмена</Button>
      </div>
    </form>
  ) : null;
  return (
    <section className="ticket-workflow">
      <Feedback error={resource.error} notice={resource.notice} />
      {resource.busy && (
        <p className="field-hint ticket-workflow__saving" role="status">
          Сохраняем…
        </p>
      )}
      {resource.loading && <div className="ticket-work-skeleton" aria-label="Загрузка условий заявки" role="status"><span /><span /><span /></div>}
      {shows("work") && workDescription}
      {section === "contacts" && !resource.loading && !resource.error && !resource.data.contacts?.length && (
        <p className="field-hint">Контакты по заявке пока не указаны.</p>
      )}
      {w && (
        <>
          {shows("work") && (
            <>
              <div className="register-heading">
                {/* The status itself is in the ticket header and path; say only what is next. */}
                {(awaitingReview && review) || waitingForReviewer ? (
                  <h3>{awaitingReview && review ? "Проверьте результат работы" :
                    w.reviewerName ? `Работу принимает ${w.reviewerName}` : "Работа ожидает проверки ответственным"}</h3>
                ) : null}
                {w.paid && (
                  <strong>
                    {w.amount === null
                      ? "Стоимость доступна согласующему"
                      : money(w.amount)}
                  </strong>
                )}
                {w.paid && resource.data.payment && (
                  <div>
                    <dt>Оплата</dt>
                    <dd>
                      {resource.data.payment.status === "confirmed"
                        ? "Подтверждена"
                        : resource.data.payment.status === "previous_terms"
                          ? "Подтверждены прежние условия"
                          : resource.data.payment.status === "revoked"
                            ? "Подтверждение отменено"
                            : "Не подтверждена"}
                    </dd>
                  </div>
                )}
              </div>
              {awaitingReview && review && (
                <div className="mvp-actions ticket-execute-actions">
                  <Button variant="primary" busy={resource.busy} onClick={() => execute("accept")}>
                    Принять результат
                  </Button>
                  <Button disabled={resource.busy} onClick={() => setReasonAction("return")}>
                    Вернуть с замечанием
                  </Button>
                </div>
              )}
              {awaitingReview && review && reasonAction === "return" && reasonForm}
              {waitingForReviewer && onOpenDiscussion && (
                <Button onClick={onOpenDiscussion}>Написать замечание в чат</Button>
              )}
              {w.pauseReason && <p>Причина паузы: {w.pauseReason}</p>}
              {w.teamId && (
                <p>Служба: {w.teamName ?? "Назначена диспетчером"}</p>
              )}
              {w.reviewerId && !waitingForReviewer && (
                <p>Принимающий: {w.reviewerName ?? "Назначен диспетчером"}</p>
              )}
              {/* One row of facts, only what differs from the usual (unpaid work,
                  optional photos) plus when the work started and finished. */}
              {(() => {
                const photos = user.role !== "tenant" && (w.requireBeforePhoto || w.requireAfterPhoto);
                const execution = resource.data.execution;
                if (!w.paid && !photos && !execution?.startedAt) return null;
                return (
                  <dl className="business-stats ticket-work-summary">
                    {w.paid && (
                      <div>
                        <dt>Платная работа</dt>
                        <dd>
                          {w.approvedVersion === w.termsVersion
                            ? "Согласована"
                            : "Нужно согласование"}
                        </dd>
                      </div>
                    )}
                    {/* Photo requirements instruct the executor, not the tenant. */}
                    {photos && (
                      <div>
                        <dt>Обязательные фото</dt>
                        <dd>
                          {w.requireBeforePhoto && w.requireAfterPhoto
                            ? "До и после работ"
                            : w.requireBeforePhoto
                              ? "До работ"
                              : "После работ"}
                        </dd>
                      </div>
                    )}
                    {execution?.startedAt && (
                      <div>
                        <dt>Начало работы</dt>
                        <dd>{workDateTime(execution.startedAt)}</dd>
                      </div>
                    )}
                    {execution?.completedAt && (
                      <div>
                        <dt>Завершение</dt>
                        <dd>{workDateTime(execution.completedAt)}</dd>
                      </div>
                    )}
                  </dl>
                );
              })()}
              <div className="mvp-actions ticket-execute-actions">
                {w.state === "awaiting_approval" &&
                  resource.data.capabilities.approve && (
                    <>
                      <Button
                        variant="primary"
                        busy={resource.busy}
                        disabled={!w.accountId}
                        onClick={() => execute("approve")}
                      >
                        Согласовать{" "}
                        {w.amount === null
                          ? "Стоимость доступна согласующему"
                          : money(w.amount)}
                      </Button>
                      <Button
                        aria-label="Отклонить стоимость"
                        onClick={() => setReasonAction("decline")}
                      >
                        Отклонить
                      </Button>
                    </>
                  )}
                {["registered", "assigned"].includes(w.state) && worker && (
                  <Button
                    variant="primary"
                    busy={resource.busy}
                    disabled={beforePhotoMissing}
                    aria-describedby={beforePhotoMissing ? `${ticketId}-before-photo` : undefined}
                    onClick={() => execute("start")}
                  >
                    Начать работу
                  </Button>
                )}
                {["registered", "assigned", "awaiting_approval"].includes(
                  w.state,
                ) &&
                  worker &&
                  ticket?.assignedTo === user.id && (
                    <Button
                      aria-label="Отказаться от задания"
                      disabled={resource.busy}
                      onClick={() => setReasonAction("refuse")}
                    >
                      Отказаться
                    </Button>
                  )}
                {w.state === "in_progress" && worker && (
                  <>
                    <Button
                      variant="primary"
                      busy={resource.busy}
                      disabled={checklistLeft > 0}
                      aria-describedby={checklistLeft > 0 ? `${ticketId}-checklist-left` : undefined}
                      onClick={() => execute("submit")}
                    >
                      Передать на приёмку
                    </Button>
                    {/* Kept apart from the main action; asks for a reason first. */}
                    <Button
                      className="ticket-pause-action"
                      onClick={() => setReasonAction("pause")}
                    >
                      Пауза
                    </Button>
                  </>
                )}
                {w.state === "paused" && worker && (
                  <Button
                    variant="primary"
                    busy={resource.busy}
                    onClick={() => execute("resume")}
                  >
                    Продолжить работу
                  </Button>
                )}
                {w.state === "accepted" && worker && !confirmClose && (
                  <Button
                    variant="primary"
                    busy={resource.busy}
                    onClick={() => setConfirmClose(true)}
                  >
                    Закрыть заявку
                  </Button>
                )}
                {w.state === "accepted" && worker && confirmClose && (
                  <div className="ticket-close-confirm" role="group" aria-label="Подтверждение закрытия">
                    <p>Закрыть заявку? После закрытия изменить её будет нельзя.</p>
                    <div className="mvp-actions">
                      <Button
                        variant="primary"
                        busy={resource.busy}
                        onClick={async () => {
                          await execute("close");
                          setConfirmClose(false);
                        }}
                      >
                        Да, закрыть
                      </Button>
                      <Button
                        disabled={resource.busy}
                        onClick={() => setConfirmClose(false)}
                      >
                        Не закрывать
                      </Button>
                    </div>
                  </div>
                )}
              </div>
              {["registered", "assigned"].includes(w.state) && worker && beforePhotoMissing && (
                <p className="field-hint" id={`${ticketId}-before-photo`}>
                  Сначала прикрепите фото до работ во вкладке «Фото».
                </p>
              )}
              {w.state === "in_progress" && worker && checklistLeft > 0 && (
                <p className="field-hint" id={`${ticketId}-checklist-left`}>
                  Осталось отметить обязательных пунктов чек-листа: {checklistLeft}.
                </p>
              )}
              {w.state === "awaiting_approval" && !w.accountId && (
                <p className="field-hint">
                  Управляющему нужно выбрать лицевой счёт в условиях работы.
                </p>
              )}
              {reasonAction !== "return" && reasonForm}
            </>
          )}
          {shows("photos") && (
            <>
              <Feedback
                error={
                  docs.error ||
                  (resource.data.capabilities.terms ? accounts.error : "")
                }
              />
              <TicketWorkPhotos
                workflow={w}
                documents={docs.data.items}
                canUpload={worker}
                busy={resource.busy}
                onUpload={upload}
                // Progress sits in the block the photo is going to, with a
                // preview, instead of "no photos yet" until the server answers.
                pending={
                  pendingPhoto && (photoTransfer.state || resource.busy)
                    ? {
                        phase: pendingPhoto.phase,
                        file: pendingPhoto.file,
                        progress: photoTransfer.state
                          ? <FileTransferProgress state={photoTransfer.state} onRetry={retryUpload} />
                          : <span className="field-hint">Сохраняем фото…</span>,
                      }
                    : null
                }
                onDownload={(document) =>
                  void downloadDocument(token, document.id, document.name).catch(error =>
                    resource.setError(error instanceof Error ? error.message : "Не удалось открыть фотографию"))
                }
              />
            </>
          )}
          {shows("conditions") && (
            <>
              <h3>Условия работы</h3>
              <dl className="business-stats">
                <div>
                  <dt>Оплата</dt>
                  <dd>
                    {w.paid
                      ? w.amount === null
                        ? "Стоимость доступна согласующему"
                        : money(w.amount)
                      : "Без оплаты"}
                  </dd>
                </div>
                <div>
                  <dt>Фото до начала</dt>
                  <dd>
                    {w.requireBeforePhoto ? "Обязательно" : "По необходимости"}
                  </dd>
                </div>
                <div>
                  <dt>Фото результата</dt>
                  <dd>
                    {w.requireAfterPhoto ? "Обязательно" : "По необходимости"}
                  </dd>
                </div>
              </dl>
              {w.paid && resource.data.payment && (
                <TicketWorkPayment
                  payment={resource.data.payment}
                  canConfirm={resource.data.capabilities.payment}
                  approved={w.approvedVersion === w.termsVersion}
                  busy={resource.busy}
                  onConfirm={execute}
                />
              )}
              <Feedback
                error={resource.data.capabilities.terms ? accounts.error : ""}
              />
              {resource.data.capabilities.planWork && ticket && (
                <TicketRequirementsEditor ticket={ticket} workflow={w} busy={resource.busy}
                  onSave={body => resource.run(async () => {
                    try {
                      await apiRequest(`/api/tickets/${ticketId}`, { token, method: "PUT", body });
                    } finally {
                      await Promise.all([resource.load(), refreshWorkspace(ticketId)]);
                    }
                  }, "План работы сохранён")} />
              )}
              {resource.data.capabilities.terms &&
                [
                  "registered",
                  "assigned",
                  "awaiting_approval",
                  "rejected",
                ].includes(w.state) && (
                  <div className="ticket-workspace-form">
                    <TicketWorkTerms
                      key={`${ticketId}:${termsRevision}`}
                      workflow={w}
                      showPhotos={!resource.data.capabilities.planWork}
                      leaseId={ticket?.leaseId}
                      accounts={accounts.data}
                      busy={resource.busy}
                      onSave={terms}
                    />
                  </div>
                )}
            </>
          )}
          {shows("work") && workFooter}
          {shows("contacts") && Boolean(resource.data.contacts?.length) && (
            <section className="ticket-work-contacts">
              {section === "all" && <h3>Контакты</h3>}
              <dl className="business-stats">
                {resource.data.contacts.map((contact) => (
                  <div key={contact.role}>
                    <dt>
                      {
                        {
                          requester: "Заявитель",
                          executor: "Исполнитель",
                          reviewer: "Принимающий",
                        }[contact.role]
                      }
                    </dt>
                    <dd>{contact.name}</dd>
                    {contact.phone && (
                      <dd>
                        <a
                          className="ticket-contact-link"
                          href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}
                        >
                          {contact.phone}
                        </a>
                      </dd>
                    )}
                    {contact.email && (
                      <dd>
                        <a
                          className="ticket-contact-link"
                          href={`mailto:${encodeURIComponent(contact.email)}`}
                        >
                          {contact.email}
                        </a>
                      </dd>
                    )}
                    {!contact.phone && !contact.email && (
                      <dd>Контактные данные не указаны</dd>
                    )}
                  </div>
                ))}
              </dl>
            </section>
          )}
          {shows("work") && (
            <>
              {worker && ticket?.maintenancePlanId && (
                <section className="ticket-maintenance-remark">
                  <h3>Техническое замечание ППР</h3>
                  <form
                    className="form-grid"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = e.currentTarget,
                        v = new FormData(form);
                      void resource.run(async () => {
                        await apiRequest(
                          `/api/maintenance/tickets/${ticketId}/change`,
                          {
                            token,
                            method: "POST",
                            body: {
                              updatedAt: ticket.updatedAt,
                              toDate: null,
                              reason: v.get("reason"),
                              remark: v.get("remark"),
                            },
                          },
                        );
                        await refreshWorkspace();
                        form.reset();
                      }, "Замечание сохранено");
                    }}
                  >
                    <label>
                      Причина / тема
                      <Input name="reason" required maxLength={10000} />
                    </label>
                    <label>
                      Техническое замечание
                      <Textarea name="remark" required maxLength={10000} />
                    </label>
                    <Button type="submit" busy={resource.busy}>
                      Сохранить замечание
                    </Button>
                  </form>
                </section>
              )}
            </>
          )}
          {shows("history") && (
            <section className="ticket-decision-history">
              <h3>
                Решения по работе{" "}
                <small>{resource.data.decisions.length}</small>
              </h3>
              <ol className="record-timeline">
                {resource.data.decisions.map((d) => (
                  <li key={d.id}>
                    {actions[d.action] ?? d.action}
                    {d.reason ? ` · ${d.reason}` : ""}
                    <small>
                      {d.actorName ? `${d.actorName} · ` : ""}
                      {workDateTime(d.createdAt)} · условия v{d.termsVersion},
                      результат v{d.resultVersion}
                    </small>
                  </li>
                ))}
              </ol>
              {!resource.data.decisions.length && (
                <p className="field-hint">Решений пока нет.</p>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
