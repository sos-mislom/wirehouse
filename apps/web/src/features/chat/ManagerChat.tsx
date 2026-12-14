import { mergePendingChat } from "../../shared/optimistic-comments";
import { submitCommentOnEnter } from "../../shared/comment-send-key";
import { PendingCommentStatus } from "../../ui/PendingCommentStatus";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useViewportSpace } from "../../ui/useViewportSpace";
import { MessageTime } from "../../ui/MessageTime";
import {
  CommentAudience,
  CommentAudienceLabel,
} from "../../ui/CommentAudience";
import { RoleAvatar } from "../../ui/RoleAvatar";
import { useWorkspace } from "../../app/WorkspaceContext";
import { formatChannel, getChatRoleLabel } from "../../shared/format";
import { Button, IconButton, Select, Textarea } from "../../ui";
import { ActionIcon } from "../business/ActionIcon";
import "./workspace.css";
import "../../ui/conversation.css";
export function ManagerChat() {
  const workspace = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  useViewportSpace(workspace);
  const {
    managerUi,
    chatThreads,
    selectedChatTenantId,
    setSelectedChatTenantId,
    t,
    selectedChatThread,
    chatBusy,
    chatMessages,
    pendingComments,
    retryPendingComment,
    locale,
    isTenant,
    handleChatSubmit,
    selectedChatTickets,
    setSelectedChatTicketId,
    selectedChatTargetTicket,
    handleFieldChange,
    setChatDraft,
    chatDraft,
    busyAction,
  } = useWorkspace();
  const visibleMessages = mergePendingChat(chatMessages, pendingComments, selectedChatTickets.map(ticket => ticket.id));
  const [conversationOpen, setConversationOpen] = useState(
    Boolean(selectedChatTenantId),
  );
  useEffect(() => {
    if (body.current && follow.current)
      body.current.scrollTop = body.current.scrollHeight;
  }, [visibleMessages.length, selectedChatTenantId, conversationOpen]);
  useLayoutEffect(() => {
    const input = composer.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(112, Math.max(44, input.scrollHeight))}px`;
  }, [chatDraft.content, conversationOpen]);
  return (
    <section
      className="mvp-page chat-workspace viewport-workspace"
      ref={workspace}
    >
      <div className="mvp-page-header">
        <div>
          <h2>{managerUi.titles.chat}</h2>
        </div>
      </div>

      <div
        className={`mvp-chat-layout ${conversationOpen ? "chat-conversation-open" : ""}`}
      >
        <article className="mvp-card chat-thread-pane">
          <div className="mvp-thread-list">
            {chatThreads.length > 0 ? (
              chatThreads.map((thread) => (
                <Button
                  variant="plain"
                  className={
                    selectedChatTenantId === thread.tenantId
                      ? "mvp-thread mvp-thread--active"
                      : "mvp-thread"
                  }
                  key={thread.tenantId}
                  onClick={() => {
                    setSelectedChatTenantId(thread.tenantId);
                    follow.current = true;
                    setConversationOpen(true);
                  }}
                  type="button"
                >
                  <div className="mvp-thread-head">
                    <strong>{thread.tenantName}</strong>
                    {thread.unreadCount > 0 ? (
                      <span>{thread.unreadCount}</span>
                    ) : null}
                  </div>
                  <p>{thread.preview}</p>
                  <small>
                    {thread.propertyName ?? "—"} · {thread.ticketCount}{" "}
                    {managerUi.chatThreadMeta}
                  </small>
                </Button>
              ))
            ) : (
              <div className="empty-state">{t.hints.noData}</div>
            )}
          </div>
        </article>

        <article className="mvp-card chat-conversation-pane">
          <div className="mvp-card-head chat-conversation-header">
            <IconButton
              label="К списку чатов"
              className="chat-back"
              onClick={() => setConversationOpen(false)}
            >
              <ActionIcon name="back" />
            </IconButton>
            <div>
              <h3>{selectedChatThread?.tenantName ?? managerUi.nav.chat}</h3>
              <small>{selectedChatThread?.propertyName ?? "—"}</small>
            </div>
          </div>

          <div
            className="mvp-chat-body conversation-body"
            ref={body}
            role="log"
            aria-label="Сообщения"
            tabIndex={0}
            onScroll={(event) => {
              const item = event.currentTarget;
              follow.current =
                item.scrollHeight - item.scrollTop - item.clientHeight < 64;
            }}
          >
            {chatBusy && visibleMessages.length === 0 ? (
              <div className="empty-state">{t.loading}</div>
            ) : visibleMessages.length > 0 ? (
              visibleMessages.map((message) => (
                <div
                  className={
                    message.direction === "incoming"
                      ? "mvp-chat-message conversation-message"
                      : "mvp-chat-message mvp-chat-message--outgoing conversation-message conversation-message--outgoing"
                  }
                  data-audience={message.audience}
                  key={message.id}
                >
                  <strong className="conversation-author">
                    <RoleAvatar
                      role={message.authorRole ?? undefined}
                      size={24}
                    />
                    <span>
                      {message.authorName ||
                        getChatRoleLabel(message.authorRole, locale, isTenant)}
                      {message.ticketNumber ? ` · ${message.ticketNumber}` : ""}
                    </span>
                    <CommentAudienceLabel
                      audience={message.audience}
                      locale={locale}
                    />
                    {message.sourceChannel !== "web" && (
                      <span className="conversation-channel">
                        {formatChannel(message.sourceChannel, locale)}
                      </span>
                    )}
                  </strong>
                  <p>{message.content}</p>
                  <MessageTime at={message.createdAt} locale={locale} />
                  <PendingCommentStatus comment={message} onRetry={retryPendingComment} locale={locale} />
                </div>
              ))
            ) : (
              <div className="empty-state">{managerUi.emptyChat}</div>
            )}
          </div>

          <form
            className="mvp-chat-form conversation-compose"
            onSubmit={handleChatSubmit}
          >
            <CommentAudience
              value={chatDraft.audience}
              locale={locale}
              disabled={busyAction === "chat-submit"}
              onChange={(audience) =>
                setChatDraft((current) => ({ ...current, audience }))
              }
            />
            {selectedChatTickets.length > 1 ? (
              <Select
                className="chat-target-select"
                aria-label="Заявка для сообщения"
                onChange={(event) =>
                  setSelectedChatTicketId(event.target.value)
                }
                value={selectedChatTargetTicket?.id ?? ""}
              >
                {selectedChatTickets.map((ticket) => (
                  <option key={ticket.id} value={ticket.id}>
                    {ticket.number} · {ticket.unitNumber ?? "—"} ·{" "}
                    {ticket.propertyName ?? "—"}
                  </option>
                ))}
              </Select>
            ) : null}
            <Textarea
              ref={composer}
              aria-label={
                chatDraft.audience === "internal"
                  ? "Сообщение сотрудникам"
                  : "Сообщение арендатору"
              }
              name="content"
              onChange={handleFieldChange(setChatDraft)}
              placeholder={locale === "ru" ? "Сообщение" : "Message"}
              onKeyDown={submitCommentOnEnter}
              rows={1}
              value={chatDraft.content}
            />
            <IconButton
              label={managerUi.send}
              variant="primary"
              disabled={
                busyAction === "chat-submit" ||
                !selectedChatTargetTicket ||
                !chatDraft.content.trim()
              }
              type="submit"
            >
              <ActionIcon name="send" />
            </IconButton>
          </form>
        </article>
      </div>
    </section>
  );
}
