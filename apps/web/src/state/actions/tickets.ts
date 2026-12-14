import { ticketSourceForClient } from "../../platform/client-platform";
import { localDay } from "../../shared/calendar";
import { useRef, useState, type FormEvent } from "react";
import {
  snapshotComment,
  clearSubmittedComment,
} from "../../shared/comment-composer";
import {
  isOpenTicket,
  MAX_ATTACHMENT_BYTES,
} from "../../../../../packages/contracts/src/domain";
import { apiRequest } from "../../api/client";
import type { UploadProgress } from "../../api/upload-transport";
import { QUEUED_MESSAGE } from "../../platform/outbox";
import { sessionIdentity } from "../../platform/session-identity";
import { useFileTransfer } from "../../ui/FileTransferProgress";
import { arrayBufferToBase64 } from "../../shared/format";
import { prepareUpload } from "../../platform/photo";
import {
  type CommentDelivery,
  type Ticket,
  type TicketAttachment,
  type TicketChecklistItem,
  type TicketComment,
} from "../../shared/types";
import type { PendingComment } from "../../shared/optimistic-comments";
import type { WorkspaceBase } from "../types";
import type { useDataActions } from "./data";
import type { useFilesActions } from "./files";
export function useTicketsActions(
  deps: Pick<
    WorkspaceBase,
    | "session"
    | "overview"
    | "setBusyAction"
    | "setError"
    | "ticketForm"
    | "ticketPhotoPending"
    | "setTicketForm"
    | "setNotice"
    | "t"
    | "isManagerShell"
    | "setManagerScreen"
    | "setTicketFrom"
    | "setSelectedSection"
    | "setServiceRecordId"
    | "isTenant"
    | "paymentProofForm"
    | "locale"
    | "paymentProofFile"
    | "setPaymentProofForm"
    | "setPaymentProofFile"
    | "selectedTicket"
    | "ticketStatusDraft"
    | "ticketAssigneeDraft"
    | "canAssignTickets"
    | "canUpdateTickets"
    | "commentForm"
    | "setCommentForm"
    | "setTicketComments"
    | "setTicketAttachments"
    | "selectedChatTargetTicket"
    | "chatDraft"
    | "managerUi"
    | "setChatDraft"
    | "tickets"
    | "setTickets"
    | "busyAction"
  > &
    Pick<ReturnType<typeof useDataActions>, "refreshWorkspace"> &
    Pick<ReturnType<typeof useFilesActions>, "openAuthenticatedFile">,
) {
  const {
    session,
    overview,
    setBusyAction,
    setError,
    ticketForm,
    ticketPhotoPending,
    setTicketForm,
    setNotice,
    t,
    isManagerShell,
    setManagerScreen,
    setTicketFrom,
    setSelectedSection,
    setServiceRecordId,
    refreshWorkspace,
    isTenant,
    paymentProofForm,
    locale,
    paymentProofFile,
    setPaymentProofForm,
    setPaymentProofFile,
    selectedTicket,
    ticketStatusDraft,
    ticketAssigneeDraft,
    canAssignTickets,
    canUpdateTickets,
    commentForm,
    setCommentForm,
    setTicketComments,
    setTicketAttachments,
    openAuthenticatedFile,
    selectedChatTargetTicket,
    chatDraft,
    managerUi,
    setChatDraft,
    tickets,
    setTickets,
    busyAction,
  } = deps;
  const currentCommentScope = useRef("");
  currentCommentScope.current = `${session ? sessionIdentity(session.token) : ""}/${selectedTicket?.id ?? ""}`;
  const currentChatScope = useRef("");
  currentChatScope.current = `${session ? sessionIdentity(session.token) : ""}/${selectedChatTargetTicket?.id ?? ""}`;
  const createScope = `${session ? sessionIdentity(session.token) : ""}/${ticketForm.unitId}`;
  const currentCreateScope = useRef(createScope);
  currentCreateScope.current = createScope;
  const ticketTransfer = useFileTransfer(createScope);
  const [pendingComments, setPendingComments] = useState<PendingComment[]>([]);
  const pendingCommentRef = useRef<PendingComment[]>([]);
  const commentOwner = session ? sessionIdentity(session.token) : "";
  const currentOwner = useRef(commentOwner);
  currentOwner.current = commentOwner;
  const [pendingChecklistItems, setPendingChecklistItems] = useState<Record<string, boolean>>({});
  const checklistInFlight = useRef(new Set<string>());
  const updatePending = (clientId: string, patch: Partial<PendingComment>) => {
    pendingCommentRef.current = pendingCommentRef.current.map(item => item.clientId === clientId ? { ...item, ...patch } : item);
    setPendingComments(pendingCommentRef.current);
  };
  const deliverPendingComment = async (entry: PendingComment, token: string) => {
    updatePending(entry.clientId, { status: "sending" });
    try {
      const result = await apiRequest<{ item: TicketComment; delivery?: CommentDelivery }>(`/api/tickets/${entry.comment.ticketId}/comments`, {
        method: "POST", token, idempotencyKey: entry.clientId,
        body: { content: entry.comment.content, audience: entry.comment.audience },
      });
      if (currentOwner.current !== entry.owner) return;
      updatePending(entry.clientId, { status: "sent", comment: result.item });
      if (currentCommentScope.current === `${entry.owner}/${entry.comment.ticketId}`)
        setTicketComments(current => current.some(item => item.id === result.item.id) ? current : [...current, result.item]);
      // A confirmed message stays visible while the ordinary workspace refresh
      // catches up; refresh latency never holds the composer or its animation.
      void refreshWorkspace().catch(() => undefined);
    } catch (error) {
      if (currentOwner.current !== entry.owner) return;
      updatePending(entry.clientId, { status: (error as { code?: string }).code === "QUEUED_OFFLINE" ? "queued" : "failed" });
    }
  };
  const enqueueComment = (ticket: Ticket, draft: { content: string; audience: "internal" | "client" }) => {
    if (!session || !draft.content.trim()) return false;
    const entry: PendingComment = {
      clientId: crypto.randomUUID(), owner: commentOwner, ticketNumber: ticket.number, status: "sending",
      comment: { id: `pending-${crypto.randomUUID()}`, ticketId: ticket.id, authorId: session.user.id,
        authorName: session.user.fullName, authorRole: session.user.role, sourceChannel: "web",
        ...snapshotComment({ ...draft, content: draft.content.trim() }, session.user.role), createdAt: new Date().toISOString() },
    };
    pendingCommentRef.current = [...pendingCommentRef.current.filter(item => item.owner === commentOwner).filter((item, index, all) => item.status !== "sent" || index >= all.length - 100), entry];
    setPendingComments(pendingCommentRef.current);
    void deliverPendingComment(entry, session.token);
    return true;
  };
  const retryPendingComment = (clientId: string) => {
    const entry = pendingCommentRef.current.find(item => item.clientId === clientId && item.owner === commentOwner && item.status === "failed");
    if (entry && session) void deliverPendingComment(entry, session.token);
  };
  const handleCreateTicket = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || !overview) {
      return;
    }
    if (ticketPhotoPending) {
      setError("Дождитесь обработки фотографии");
      return;
    }

    setBusyAction("ticket-create");
    setError("");

    const relatedLease = overview.leases.find(
      (lease) =>
        lease.unitId === ticketForm.unitId && lease.stage !== "terminated",
    );
    const clearCreatedDraft = () => setTicketForm((current) => ({
      ...current, title: "", description: "", category: "maintenance", priority: "medium",
      ticketTypeId: null, customFields: {}, preferredVisit: null, initialComment: "",
      initialPhotos: [], equipmentId: null, serviceId: null,
      sourceChannel:ticketSourceForClient(),
    }));

    try {
      const submit = (onUploadProgress?: (value: UploadProgress) => void) => apiRequest<{ item: Ticket }>("/api/tickets", {
        method: "POST",
        token: session.token,
        onUploadProgress,
        body: {
          ...ticketForm,
          priority: ["admin", "manager"].includes(session.user.role) ? ticketForm.priority : undefined,
          tenantId:
            session.user.role === "tenant"
              ? session.user.tenantId
              : (relatedLease?.tenantId ?? null),
        },
      });
      const result = await (ticketForm.initialPhotos.length ? ticketTransfer.track(submit) : submit());
      if (currentCreateScope.current !== createScope) return;
      clearCreatedDraft();
      setNotice(t.messages.ticketCreated);
      if (isManagerShell) {
        setTicketFrom("tickets");
        setManagerScreen("ticket-detail");
      } else {
        setServiceRecordId(result.item.id);
        setSelectedSection("service");
      }
      await refreshWorkspace(result.item.id);
    } catch (caughtError) {
      if (currentCreateScope.current !== createScope) return;
      if ((caughtError as { code?: string }).code === "QUEUED_OFFLINE") {
        clearCreatedDraft();
        setNotice(QUEUED_MESSAGE);
        // A queued creation has no server id yet. Return to the register;
        // the ordinary outbox refresh adds its real record after acceptance.
        if (isManagerShell) setManagerScreen("tickets");
        else { setServiceRecordId(""); setSelectedSection("service"); }
        return;
      }
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Ticket create failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handlePaymentProofSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || !overview || !isTenant) {
      return;
    }

    const lease =
      overview.leases.find((item) => item.id === paymentProofForm.leaseId) ??
      overview.leases[0];
    if (!lease) {
      setError(locale === "ru" ? "Договор не найден" : "Lease not found");
      return;
    }

    setBusyAction("payment-proof");
    setError("");

    try {
      const result = await apiRequest<{ item: Ticket }>("/api/tickets", {
        method: "POST",
        token: session.token,
        body: {
          unitId: lease.unitId,
          category: "billing",
          title:
            locale === "ru"
              ? `Подтверждение оплаты ${lease.contractNumber}`
              : `Payment proof ${lease.contractNumber}`,
          description:
            `${locale === "ru" ? "Арендатор отправил оплату на проверку." : "Tenant submitted payment for review."}\n` +
            `${locale === "ru" ? "Договор" : "Contract"}: ${lease.contractNumber}\n` +
            `${locale === "ru" ? "Сумма" : "Amount"}: ${paymentProofForm.amount || "—"}\n` +
            `${locale === "ru" ? "Дата оплаты" : "Paid at"}: ${paymentProofForm.paidAt || "—"}\n` +
            `${locale === "ru" ? "Референс" : "Reference"}: ${paymentProofForm.reference || "—"}`,
        },
      });

      if (paymentProofFile) {
        const proof = await prepareUpload(paymentProofFile);
        const buffer = await proof.arrayBuffer();
        await apiRequest(`/api/tickets/${result.item.id}/attachments`, {
          method: "POST",
          token: session.token,
          body: {
            fileName: proof.name,
            mimeType: proof.type || "application/octet-stream",
            contentBase64: arrayBufferToBase64(buffer),
          },
        });
      }

      setPaymentProofForm((current) => ({
        ...current,
        amount: "",
        paidAt: localDay(),
        reference: "",
      }));
      setPaymentProofFile(null);
      setNotice(
        locale === "ru"
          ? "Оплата отправлена менеджеру на проверку"
          : "Payment proof sent for manager review",
      );
      await refreshWorkspace();
      setSelectedSection("leases");
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Payment proof failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const updateSelectedTicket = async (
    draft: { status?: string; assignedTo?: string | null } = {},
  ) => {
    if (!session || !selectedTicket) {
      return;
    }

    const nextStatus = draft.status ?? ticketStatusDraft;
    const nextAssignee =
      draft.assignedTo !== undefined
        ? draft.assignedTo
        : ticketAssigneeDraft || null;

    setBusyAction("ticket-update");
    setError("");

    try {
      const reopening =
        ["resolved", "closed"].includes(selectedTicket.status) &&
        !["resolved", "closed", "rejected"].includes(nextStatus);
      const reopenReason = reopening
        ? window.prompt(
            locale === "ru" ? "Причина переоткрытия заявки" : "Reopen reason",
          )
        : "";
      if (reopening && !reopenReason?.trim()) {
        setError(
          locale === "ru"
            ? "Нужна причина переоткрытия"
            : "Reopen reason is required",
        );
        setBusyAction("");
        return;
      }

      await apiRequest(`/api/tickets/${selectedTicket.id}`, {
        method: "PUT",
        token: session.token,
        body: {
          status: nextStatus,
          updatedAt: selectedTicket.updatedAt,
          reopenReason,
          ...(canAssignTickets ? { assignedTo: nextAssignee } : {}),
        },
      });
      setNotice(t.messages.statusUpdated);
      await refreshWorkspace(selectedTicket.id);
    } catch (caughtError) {
      if ((caughtError as {code?:string}).code === "QUEUED_OFFLINE") {
        setNotice(QUEUED_MESSAGE);
        return;
      }
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Ticket update failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleCancelTicket = async (ticket: Ticket) => {
    if (!session || !isTenant) {
      return;
    }

    setBusyAction(`ticket-cancel-${ticket.id}`);
    setError("");

    try {
      await apiRequest(`/api/tickets/${ticket.id}`, {
        method: "PUT",
        token: session.token,
        body: {
          status: "rejected",
          updatedAt: ticket.updatedAt,
        },
      });
      setNotice(locale === "ru" ? "Заявка отменена" : "Ticket cancelled");
      await refreshWorkspace(ticket.id);
    } catch (caughtError) {
      if ((caughtError as {code?:string}).code === "QUEUED_OFFLINE") {
        setNotice(QUEUED_MESSAGE);
        return;
      }
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Ticket cancel failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const toggleChecklistItem = async (ticketId: string, item: TicketChecklistItem) => {
    if (!session || !canUpdateTickets) return;
    const key = `${commentOwner}/${ticketId}/${item.id}`;
    if (checklistInFlight.current.has(key)) return;
    const owner = commentOwner, completed = !item.completed;
    checklistInFlight.current.add(key);
    setPendingChecklistItems(current => ({ ...current, [key]: completed }));
    setError("");
    try {
      const result = await apiRequest<{ ticket: Ticket }>(`/api/tickets/${ticketId}/checklist/${item.id}`, { method: "PUT", token: session.token, body: { completed } });
      if (currentOwner.current === owner) {
        setTickets(current => current.map(ticket => ticket.id === ticketId && ticket.updatedAt <= result.ticket.updatedAt ? result.ticket : ticket));
      }
    } catch (error) {
      if (currentOwner.current === owner) setError(error instanceof Error ? error.message : "Не удалось сохранить пункт");
    } finally {
      checklistInFlight.current.delete(key);
      if (currentOwner.current === owner) setPendingChecklistItems(current => { const next = { ...current }; delete next[key]; return next; });
    }
  };

  const handleCommentSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!session || !selectedTicket) return;
    const draft = { ...commentForm };
    if (enqueueComment(selectedTicket, draft)) {
      setError("");
      setCommentForm(current => clearSubmittedComment(current, draft));
    }
  };

  const reloadTicketAttachments = async (ticketId: string) => {
    if (!session) {
      return;
    }

    const result = await apiRequest<{ items: TicketAttachment[] }>(
      `/api/tickets/${ticketId}/attachments`,
      {
        token: session.token,
      },
    );
    setTicketAttachments(result.items);
  };

  const handleTicketAttachmentUpload = async (
    ticketId: string,
    original: File | null,
    onUploadProgress?: (progress: UploadProgress) => void,
  ) => {
    if (!session || !original) {
      return false;
    }

    if (original.size > MAX_ATTACHMENT_BYTES) {
      setError("Максимальный размер файла — 100 МБ");
      return false;
    }
    setBusyAction(`ticket-attachment-upload-${ticketId}`);
    setError("");

    try {
      const file = await prepareUpload(original);
      const buffer = await file.arrayBuffer();
      await apiRequest(`/api/tickets/${ticketId}/attachments`, {
        method: "POST",
        token: session.token,
        onUploadProgress,
        body: {
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          contentBase64: arrayBufferToBase64(buffer),
        },
      });
      await reloadTicketAttachments(ticketId);
      await refreshWorkspace(ticketId);
      setNotice(locale === "ru" ? "Файл прикреплён" : "File attached");
      return true;
    } catch (caughtError) {
      if ((caughtError as { code?: string }).code === "QUEUED_OFFLINE") {
        setNotice(QUEUED_MESSAGE);
        return true;
      }
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Attachment upload failed",
      );
      return false;
    } finally {
      setBusyAction("");
    }
  };

  const openTicketAttachment = (
    ticketId: string,
    attachment: TicketAttachment,
  ) =>
    openAuthenticatedFile(
      `/api/tickets/${ticketId}/attachments/${attachment.id}`,
    );

  const deleteTicketAttachment = async (
    ticketId: string,
    attachmentId: string,
  ) => {
    if (!session) {
      return;
    }

    setBusyAction(`ticket-attachment-delete-${attachmentId}`);
    setError("");

    try {
      await apiRequest(`/api/tickets/${ticketId}/attachments/${attachmentId}`, {
        method: "DELETE",
        token: session.token,
      });
      await reloadTicketAttachments(ticketId);
      await refreshWorkspace(ticketId);
      setNotice(t.messages.deleted);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Attachment delete failed",
      );
    } finally {
      setBusyAction("");
    }
  };

  const handleChatSubmit = async (event: FormEvent): Promise<boolean> => {
    event.preventDefault();
    if (!session || !selectedChatTargetTicket || !chatDraft.content.trim()) {
      if (!selectedChatTargetTicket) setError(managerUi.noThreadTarget);
      return false;
    }
    const draft = { ...chatDraft };
    const queued = enqueueComment(selectedChatTargetTicket, draft);
    if (queued) { setError(""); setChatDraft(current => clearSubmittedComment(current, draft)); }
    return queued;
  };

  const moveBoardTicket = async (ticketId: string, status: string) => {
    const ticket = tickets.find((t) => t.id === ticketId);
    if (!session || !ticket || ticket.status === status || busyAction) return;
    const reopenReason =
      !isOpenTicket(ticket.status) && isOpenTicket(status)
        ? window.prompt("Причина возобновления заявки")
        : undefined;
    if (reopenReason === null || reopenReason === "") return;
    // Closing or cancelling from a board select is one stray tap away.
    if (
      (status === "closed" || status === "rejected") &&
      !window.confirm(
        status === "closed"
          ? `Закрыть заявку ${ticket.number}? После закрытия её нельзя будет изменить.`
          : `Отменить заявку ${ticket.number}?`,
      )
    )
      return;
    setBusyAction("kanban");
    setError("");
    try {
      await apiRequest(`/api/tickets/${ticketId}`, {
        token: session.token,
        method: "PUT",
        body: { status, reopenReason, updatedAt: ticket.updatedAt },
      });
      await refreshWorkspace();
    } catch (error) {
      if ((error as {code?:string}).code === "QUEUED_OFFLINE") {
        setNotice(QUEUED_MESSAGE);
        return;
      }
      setError(
        error instanceof Error ? error.message : "Не удалось изменить статус",
      );
    } finally {
      setBusyAction("");
    }
  };
  return {
    pendingComments: pendingComments.filter(item => item.owner === commentOwner),
    pendingChecklistItems: Object.fromEntries(Object.entries(pendingChecklistItems).filter(([key]) => key.startsWith(`${commentOwner}/`)).map(([key, value]) => [key.slice(commentOwner.length + 1), value])),
    retryPendingComment,
    ticketUploadProgress: ticketTransfer.state,
    handleCreateTicket,
    handlePaymentProofSubmit,
    updateSelectedTicket,
    handleCancelTicket,
    toggleChecklistItem,
    handleCommentSubmit,
    reloadTicketAttachments,
    handleTicketAttachmentUpload,
    openTicketAttachment,
    deleteTicketAttachment,
    handleChatSubmit,
    moveBoardTicket,
  };
}
