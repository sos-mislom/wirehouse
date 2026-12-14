import { isOpenTicket } from "../../../../../packages/contracts/src/domain.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MessageTime } from "../../ui/MessageTime";
import {
  CommentAudience,
  CommentAudienceLabel,
} from "../../ui/CommentAudience";
import { RoleAvatar } from "../../ui/RoleAvatar";
import { useViewportSpace } from "../../ui/useViewportSpace";
import { apiRequest } from "../../api/client";
import { notificationCommentTarget } from "../../shared/notification-comment";
import { ActionIcon } from "../business/ActionIcon";
import {
  TicketWorkflowView,
  useTicketWorkflowModel,
} from "../business/TicketWorkflowPanel";
import { DocumentRegistry } from "../business/DocumentRegistry";
import { useWorkspace } from "../../app/WorkspaceContext";
import { TicketOperations } from "../operations/TicketOperations";
import { formatDateTime, getTicketStatusLabel } from "../../shared/format";
import type { Ticket, TicketComment } from "../../shared/types";
import { Button, IconButton, Textarea } from "../../ui";
import { WorkspaceTabs } from "../../ui/WorkspaceTabs";
import { TicketAttachmentBlock } from "./TicketAttachmentBlock";
import { TicketOperationsBlock } from "./TicketOperationsBlock";
import { TicketPath, ticketProgress } from "./TicketPath";
import {TicketControl} from "./TicketControl";
import { TicketRoutingEditor } from "./TicketRoutingEditor";
import "./workspace.css";
import "./mobile-service.css";
import "./ticket-conversation.css";
import "../../ui/conversation.css";
import { mergePendingComments } from "../../shared/optimistic-comments";
import { submitCommentOnEnter } from "../../shared/comment-send-key";
import { PendingCommentStatus } from "../../ui/PendingCommentStatus";

const views = [
  { id: "work", label: "Работа" },
  { id: "conditions", label: "Условия" },
  { id: "discussion", label: "Обсуждение" },
  { id: "files", label: "Фото и файлы" },
  { id: "documents", label: "Документы" },
  { id: "history", label: "История" },
  { id: "context", label: "Связи" },
  { id: "costs", label: "Затраты" },
  { id: "contacts", label: "Контакты" },
] as const;
type View = (typeof views)[number]["id"];
const tenantViews = [views[0], views[2], views[3], views[8], views[4], views[1], views[5]];
function readView(key: string, isTenant: boolean): View {
  try {
    const saved = sessionStorage.getItem(key);
    return (isTenant ? tenantViews : views).find((view) => view.id === saved)?.id ?? "work";
  } catch {
    return "work";
  }
}

export function ManagerTicketDetail() {
  const { selectedTicket, session, setManagerScreen, ticketFrom } = useWorkspace();
  return selectedTicket ? (
    <TicketRecord
      key={`${session.user.id}:${selectedTicket.id}`}
      ticket={selectedTicket}
    />
  ) : (
    <section className="mvp-page ticket-record">
      <div className="empty-state ticket-not-found" role="status">
        <strong>Заявка не найдена</strong>
        <p>Её могли удалить, или у вас нет к ней доступа.</p>
        <Button variant="primary" onClick={() => setManagerScreen(ticketFrom || "tickets")}>
          К списку заявок
        </Button>
      </div>
    </section>
  );
}

export function TicketRecord({
  ticket,
  onBack,
}: {
  ticket: Ticket;
  onBack?: () => void;
}) {
  const {
    setManagerScreen,
    ticketFrom,
    managerUi,
    session,
    overview,
    operations,
    refreshWorkspace,
    openUnitDetail,
    openTenantDetail,
    openTicketDetail,
    tickets,
    t,
    canUpdateTickets,
    busyAction,
    canAssignTickets,
    locale,
    ticketHistory,
    ticketComments,
    pendingComments,
    retryPendingComment,
    handleCommentSubmit,
    handleFieldChange,
    setCommentForm,
    commentForm,
    ticketAttachments,
    isManagerShell,
    isWorker,
    isTenant,
    handleCancelTicket,
    ticketNotification,
    setTicketNotification,
  } = useWorkspace();
  const model = useTicketWorkflowModel(ticket.id);
  const progress = ticketProgress(ticket, model.w, ticketHistory, locale);
  const canEditTicket = canUpdateTickets && model.resource.data.capabilities.execute;
  const discussionComments = mergePendingComments(ticketComments, pendingComments, ticket.id);
  const storageKey = `wirehouse.ticket.view.v2:${session.user.id}:${ticket.id}`;
  const [view, setView] = useState<View>(() => readView(storageKey, isTenant));
  const recordFrame = useRef<HTMLElement>(null);
  // On a phone the header stays on top while the work scrolls; once the
  // user scrolls it folds to the number, status and a one-line title.
  const [headerFolded, setHeaderFolded] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      // Fold only when the page stays scrollable after folding, so it
      // cannot bounce between the two states at the end of a short card.
      const room =
        document.documentElement.scrollHeight - window.innerHeight > 320;
      setHeaderFolded((folded) =>
        !query.matches ? false : folded ? y > 4 : y > 48 && room,
      );
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    query.addEventListener("change", update);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      query.removeEventListener("change", update);
    };
  }, [ticket.id]);
  const messageBody = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const followMessages = useRef(true);
  useViewportSpace(recordFrame, view === "discussion");
  const [commentJump, setCommentJump] = useState<{
    requestId: string;
    message?: string;
    createdAt?: string;
  } | null>(null);
  const [commentToReveal, setCommentToReveal] = useState<{
    id: string;
    requestId: string;
  } | null>(null);
  useEffect(() => {
    if (ticketNotification?.id !== ticket.id) return;
    setCommentToReveal(null);
    setView(ticketNotification.view);
    setCommentJump(
      ticketNotification.view === "discussion"
        ? {
            requestId: ticketNotification.requestId,
            message: ticketNotification.message,
            createdAt: ticketNotification.createdAt,
          }
        : null,
    );
    setTicketNotification(null);
  }, [ticketNotification?.requestId, ticket.id]);
  useEffect(() => {
    if (!commentJump) return;
    if (view !== "discussion") {
      setCommentJump(null);
      setCommentToReveal(null);
      return;
    }
    let cancelled = false;
    // Resolve the comment from a fresh, authenticated response. The live query
    // owns the thread; this lookup must never overwrite a newer cached result.
    void apiRequest<{ items: TicketComment[] }>(
      `/api/tickets/${ticket.id}/comments`,
      { token: session.token },
    )
      .then(({ items }) => {
        if (cancelled) return;
        const id = notificationCommentTarget(items, commentJump);
        if (id) setCommentToReveal({ id, requestId: commentJump.requestId });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [commentJump?.requestId, ticket.id, session.token, view, ticketComments]);
  useLayoutEffect(() => {
    if (
      !commentToReveal ||
      commentToReveal.requestId !== commentJump?.requestId ||
      view !== "discussion" ||
      ticketNotification?.id === ticket.id
    )
      return;
    const comment = document.getElementById(
      `ticket-comment-${commentToReveal.id}`,
    );
    if (!comment) return;
    const body = messageBody.current;
    if (!body) return;
    const box = comment.getBoundingClientRect();
    body.scrollTop +=
      box.top -
      body.getBoundingClientRect().top -
      (body.clientHeight - box.height) / 2;
    followMessages.current =
      body.scrollHeight - body.scrollTop - body.clientHeight < 64;
    comment.focus({ preventScroll: true });
    setCommentToReveal(null);
    setCommentJump(null);
  }, [commentToReveal, ticketComments, view, ticketNotification?.requestId]);
  useLayoutEffect(() => {
    if (view !== "discussion" || commentJump || ticketNotification) return;
    const body = messageBody.current;
    if (body && followMessages.current) body.scrollTop = body.scrollHeight;
  }, [view, discussionComments.length, ticket.id]);
  useLayoutEffect(() => {
    const input = composer.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(112, Math.max(44, input.scrollHeight))}px`;
  }, [commentForm.content, view]);
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, view);
    } catch {
      /* Selection works without browser storage. */
    }
  }, [storageKey, view]);
  const idPrefix = `ticket-${ticket.id}`;
  const panel = (id: View) => ({
    id: `${idPrefix}-panel-${id}`,
    role: "tabpanel" as const,
    "aria-labelledby": `${idPrefix}-tab-${id}`,
    hidden: view !== id,
    tabIndex: 0,
  });
  const orderedViews = isWorker
    ? [
        views[0],
        views[3],
        views[2],
        views[8],
        views[4],
        views[5],
        views[6],
        views[7],
        views[1],
      ]
    : isTenant
      ? tenantViews
      : views;
  const items = orderedViews
    .map((item) => ({
      ...item,
      mobileLabel:
        item.id === "files"
          ? "Фото"
          : item.id === "discussion"
            ? "Чат"
            : item.label,
      ...(!isManagerShell && item.id === "discussion" ? { label: "Чат" } : {}),
      ...(!isManagerShell && item.id === "files" ? { label: "Фото" } : {}),
      ...(item.id === "discussion" && ticketComments.length
        ? { count: ticketComments.length }
        : {}),
      ...(item.id === "files"
        ? {
            count:
              ticketAttachments.length +
              model.docs.data.items.filter(
                (d) =>
                  d.category === "photo" &&
                  d.links.some(
                    (link) =>
                      link.entityType === "tickets" &&
                      link.entityId === ticket.id &&
                      ["before", "after"].includes(link.phase ?? ""),
                  ),
              ).length,
          }
        : {}),
      ...(item.id === "history"
        ? { count: ticketHistory.length + model.resource.data.decisions.length }
        : {}),
    }))
    .map((item) =>
      !isManagerShell && item.count === 0
        ? { ...item, count: undefined }
        : item,
    );
  return (
    <section
      className={`mvp-page ticket-record${!isManagerShell ? " ticket-record--personal" : ""}${isWorker ? " ticket-record--worker" : ""}${view === "discussion" ? " viewport-workspace" : ""}`}
      ref={recordFrame}
      data-record-view={view}
    >
      <header
        className="workspace-record-header ticket-record-header"
        data-folded={headerFolded && view !== "discussion" ? "" : undefined}
      >
        <div className="ticket-record-heading">
          <IconButton
            label={managerUi.back}
            onClick={onBack ?? (() => setManagerScreen(ticketFrom))}
          >
            <ActionIcon name="back" />
          </IconButton>
          <div className="ticket-record-title">
            <div className="ticket-record-meta">
              <span className="record-number">{ticket.number}</span>
              <span className={`status-pill status-pill--${progress.status}`}>
                {progress.label}
              </span>
            </div>
            <h2 title={ticket.title}>{ticket.title}</h2>
            {!isManagerShell && (
              <p className="ticket-record-location">
                {ticket.unitNumber
                  ? `Помещение ${ticket.unitNumber}`
                  : "Помещение не указано"}
                {ticket.propertyName ? ` · ${ticket.propertyName}` : ""}
              </p>
            )}
          </div>
        </div>
        <TicketPath
          key={ticket.id}
          ticket={ticket}
          progress={progress}
          locale={locale}
        />
        <WorkspaceTabs
          idPrefix={idPrefix}
          label="Разделы заявки"
          items={items}
          mobilePrimary={["work", "files", "discussion"]}
          mobileScroll
          value={view}
          onChange={(id) => {
            setView(id as View);
            if (id === "discussion") followMessages.current = true;
            window.scrollTo({ top: 0, behavior: "instant" });
          }}
        />
      </header>

      <section {...panel("work")} className="ticket-work-panel">
        <div className="ticket-work-layout">
          <article className="workspace-surface ticket-work-main">
            <TicketWorkflowView
              model={model}
              section="work"
              onOpenDiscussion={() => {
                followMessages.current = true;
                setView("discussion");
                window.scrollTo({ top: 0, behavior: "instant" });
              }}
              workDescription={
                ticket.description && (
                  <p className="ticket-description">{ticket.description}</p>
                )
              }
              workFooter={
                isWorker && ticket.checklistItems.length > 0 ? (
                  <section className="ticket-work-checklist">
                    <h3>Чек-лист</h3>
                    <TicketOperationsBlock
                      ticket={ticket}
                      workflow={model.resource.data}
                      includeContext={false}
                    />
                  </section>
                ) : undefined
              }
            />
            {isTenant &&
              ["new", "accepted", "waiting_tenant"].includes(ticket.status) && (
                <Button
                  variant="danger"
                  busy={busyAction === `ticket-cancel-${ticket.id}`}
                  onClick={() => void handleCancelTicket(ticket)}
                >
                  {locale === "ru" ? "Отменить заявку" : "Cancel ticket"}
                </Button>
              )}
          </article>
          <aside className="workspace-surface ticket-work-context">
            <h3>Контекст заявки</h3>
            <dl className="ticket-context-facts">
              <div>
                <dt>{t.fields.property}</dt>
                <dd>{ticket.propertyName ?? "—"}</dd>
              </div>
              {model.resource.data.location?.building && (
                <div>
                  <dt>{locale === "ru" ? "Корпус" : "Building"}</dt>
                  <dd>{model.resource.data.location.building}</dd>
                </div>
              )}
              <div>
                <dt>{t.fields.unit}</dt>
                <dd>{ticket.unitNumber ?? "—"}</dd>
              </div>
              <div>
                <dt>{t.fields.tenant}</dt>
                <dd>{ticket.tenantName ?? "—"}</dd>
              </div>
              {ticket.createdByName && !isTenant && (
                <div>
                  <dt>{locale === "ru" ? "Зарегистрировал" : "Registered by"}</dt>
                  <dd>{ticket.createdByName}</dd>
                </div>
              )}
              {model.resource.data.accountNumber && (
                <div>
                  <dt>{locale === "ru" ? "Лицевой счёт" : "Personal account"}</dt>
                  <dd>{model.resource.data.accountNumber}</dd>
                </div>
              )}
              {!isTenant && !(canEditTicket && canAssignTickets && model.resource.data.routing && isOpenTicket(ticket.status)) && <div>
                <dt>{t.fields.priority}</dt>
                <dd>
                  {
                    t.ticketPriorities[
                      ticket.priority as keyof typeof t.ticketPriorities
                    ]
                  }
                </dd>
              </div>}
              {(!canAssignTickets || !model.resource.data.routing) && !(isWorker && ticket.assignedTo === session.user.id) && (
                <div>
                  <dt>{locale === "ru" ? "Исполнитель" : "Assignee"}</dt>
                  <dd>{ticket.assignedToName || "Не назначен"}</dd>
                </div>
              )}
            </dl>
            <TicketControl ticket={ticket} mode="timing" canAcknowledge={model.resource.data.capabilities.execute} onAcknowledge={()=>model.execute("acknowledge")} />
            {/* A closed or cancelled ticket is final: no reassignment. */}
            {canEditTicket && canAssignTickets && !["closed", "rejected"].includes(ticket.status) && (
              <TicketRoutingEditor ticket={ticket} workflow={model.resource.data.item}
                loading={model.resource.loading}
                options={model.resource.data.routing} onSaved={async () => { await model.resource.load(); await refreshWorkspace(ticket.id); }}/>
            )}
            {/* The tenant already sees the deadlines above; the checklist is the team's. */}
            {!isWorker && !isTenant && (ticket.checklistItems.length > 0 || model.resource.data.capabilities.planWork) && (
              <>
                <div className="register-heading">
                  <h3>Чек-лист</h3>
                  {model.resource.data.capabilities.planWork && <IconButton label="Изменить план работы"
                    onClick={() => { setView("conditions"); window.scrollTo({ top: 0, behavior: "instant" }); }}>
                    <ActionIcon name="edit" />
                  </IconButton>}
                </div>
                <TicketOperationsBlock ticket={ticket} workflow={model.resource.data} includeContext={false} />
              </>
            )}
          </aside>
        </div>
      </section>

      <section
        {...panel("conditions")}
        className="workspace-surface ticket-conditions-panel"
      >
        <TicketWorkflowView model={model} section="conditions" />
      </section>

      <section {...panel("contacts")} className="workspace-surface">
        {view === "contacts" && <TicketWorkflowView model={model} section="contacts" />}
      </section>

      <section {...panel("discussion")} className="ticket-discussion-panel">
        <div
          className="comment-list mvp-chat-body conversation-body"
          ref={messageBody}
          role="log"
          aria-label={locale === "ru" ? "Сообщения заявки" : "Ticket messages"}
          aria-live="polite"
          tabIndex={0}
          onScroll={(event) => {
            const body = event.currentTarget;
            followMessages.current =
              body.scrollHeight - body.scrollTop - body.clientHeight < 64;
          }}
        >
          {discussionComments.length ? (
            discussionComments.map((comment) => (
              <article
                className={`comment-card mvp-chat-message conversation-message${comment.authorId === session.user.id ? " mvp-chat-message--outgoing conversation-message--outgoing" : ""}`}
                data-audience={isTenant ? undefined : comment.audience}
                key={comment.id}
                id={`ticket-comment-${comment.id}`}
                tabIndex={-1}
              >
                <strong
                  className="conversation-author"
                  title={comment.authorName ?? undefined}
                >
                  <RoleAvatar
                    role={comment.authorRole ?? undefined}
                    size={24}
                  />
                  <span>
                    {comment.authorId === session.user.id
                      ? locale === "ru"
                        ? "Вы"
                        : "You"
                      : (comment.authorName ?? "—")}
                  </span>
                  {session.user.role !== "tenant" && (
                    <CommentAudienceLabel
                      audience={comment.audience}
                      locale={locale}
                    />
                  )}
                </strong>
                <p>{comment.content}</p>
                <MessageTime at={comment.createdAt} locale={locale} />
                <PendingCommentStatus comment={comment} onRetry={retryPendingComment} locale={locale} />
              </article>
            ))
          ) : (
            <div className="empty-state">{t.hints.commentEmpty}</div>
          )}
        </div>
        <form
          className="comment-form ticket-comment-compose conversation-compose"
          onSubmit={(event) => {
            followMessages.current = true;
            void handleCommentSubmit(event);
          }}
        >
          {session.user.role !== "tenant" && (
            <CommentAudience
              value={commentForm.audience}
              locale={locale}
              disabled={busyAction === "ticket-comment"}
              onChange={(audience) =>
                setCommentForm((current) => ({ ...current, audience }))
              }
            />
          )}
          <Textarea
            ref={composer}
            name="content"
            aria-label={locale === "ru" ? "Комментарий" : "Comment"}
            placeholder={locale === "ru" ? "Сообщение" : "Message"}
            onChange={handleFieldChange(setCommentForm)}
            onKeyDown={submitCommentOnEnter}
            rows={1}
            value={commentForm.content}
          />
          <IconButton
            label={t.actions.addComment}
            variant="primary"
            busy={busyAction === "ticket-comment"}
            disabled={!commentForm.content.trim()}
            type="submit"
          >
            <ActionIcon name="send" />
          </IconButton>
        </form>
      </section>

      <section
        {...panel("files")}
        className="workspace-surface ticket-files-panel"
      >
        <TicketWorkflowView model={model} section="photos" />
        <TicketAttachmentBlock ticket={ticket} title="Вложения заявки" />
      </section>

      <section
        {...panel("documents")}
        className="workspace-surface ticket-documents-panel"
      >
        <DocumentRegistry entityType="tickets" entityId={ticket.id} includeInstructions />
      </section>

      <section
        {...panel("history")}
        className="workspace-surface ticket-history-panel"
      >
        <TicketWorkflowView model={model} section="history" />
        <section className="ticket-status-history">
          <h3>{locale === "ru" ? "Изменения заявки" : "Ticket changes"}</h3>
          <div className="comment-list">
            {ticketHistory.length ? (
              ticketHistory.map((event) => (
                <article className="comment-card" key={event.id}>
                  <div className="comment-meta">
                    <strong>
                      {(
                        {
                          comment_added: locale === "ru" ? "Комментарий" : "Comment",
                          attachment_added: locale === "ru" ? "Файл прикреплён" : "File attached",
                          attachment_removed: locale === "ru" ? "Файл удалён" : "File removed",
                          assignment_changed:
                            locale === "ru"
                              ? "Назначение исполнителя"
                              : "Assignee changed",
                          category_changed:
                            locale === "ru"
                              ? "Изменение категории"
                              : "Category changed",
                          ticket_type_changed:locale==="ru"?"Изменение типа обращения":"Ticket type changed",
                          work_requirements_changed:locale==="ru"?"Изменён план работы":"Work plan changed",
                          routing_changed:locale==="ru"?"Назначение службы и принимающего":"Team and reviewer changed",
                          relationship_changed:locale==="ru"?"Связь с заявкой":"Ticket relationship changed",
                          priority_changed:
                            locale === "ru"
                              ? "Изменение приоритета"
                              : "Priority changed",
                          sla_recalculated: locale === "ru" ? "Пересчёт срока по приоритету" : "Deadline recalculated",
                          sla_changed:
                            locale === "ru"
                              ? "Изменение срока"
                              : "Deadline changed",
                        } as Record<string, string>
                      )[event.type] ??
                        (event.fromStatus
                          ? `${getTicketStatusLabel(event.fromStatus, locale)} → ${getTicketStatusLabel(event.toStatus, locale)}`
                          : getTicketStatusLabel(event.toStatus, locale))}
                    </strong>
                    <time dateTime={event.createdAt}>
                      {formatDateTime(event.createdAt, locale)}
                    </time>
                  </div>
                  <p>
                    {event.createdByName ?? "Система"}
                    {event.reason ? ` · ${event.reason}` : ""}
                  </p>
                </article>
              ))
            ) : (
              <div className="empty-state">История пока пустая.</div>
            )}
          </div>
        </section>
      </section>

      {!isTenant && <section
        {...panel("context")}
        className="workspace-surface ticket-links-panel"
      >
        <TicketControl ticket={ticket} mode="context" />
        <TicketOperations
          token={session.token}
          ticket={ticket}
          overview={overview}
          operations={operations}
          onRefresh={refreshWorkspace}
          onUnit={openUnitDetail}
          onTenant={openTenantDetail}
          onTicket={openTicketDetail}
          tickets={tickets}
          readOnly={!canEditTicket}
          canEditLinks={isManagerShell}
          canNavigateContext={isManagerShell}
          section="links"
        />
      </section>}
      {!isTenant && <section
        {...panel("costs")}
        className="workspace-surface ticket-costs-panel"
      >
        <TicketOperations
          token={session.token}
          ticket={ticket}
          overview={overview}
          operations={operations}
          onRefresh={refreshWorkspace}
          onUnit={openUnitDetail}
          onTenant={openTenantDetail}
          onTicket={openTicketDetail}
          tickets={tickets}
          readOnly={!canEditTicket}
          canEditLinks={isManagerShell}
          canNavigateContext={isManagerShell}
          section="work"
        />
      </section>}
    </section>
  );
}
