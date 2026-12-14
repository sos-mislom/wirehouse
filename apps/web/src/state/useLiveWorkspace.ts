import { useEffect, useMemo, useRef } from "react";
import {
  useLiveQuery,
  useRealtimeSession,
} from "../realtime/RealtimeContext";
import type { WorkspaceModel } from "./useWorkspaceModel";
import type { OperationsData } from "../features/operations/shared";
import { refreshAuthentication } from "../api/session";
import { chatQueryTickets, chatHistoryPath, chatMessagesForTickets } from "../shared/chat-query-plan";
import { canAccessManagerScreen, canUseImport } from "../shared/manager-screen-access";
import type {
  Overview,
  Ticket,
  SessionUser,
  TicketComment,
  TicketAttachment,
  TicketHistoryEvent,
  TenantDetail,
  ChecklistTemplate,
  BillingInvoice,
  BillingReconciliation,
  ImportBatch,
  ImportApproval,
} from "../shared/types";

function useResult<T>(
  token: string | undefined,
  path: string,
  enabled: boolean,
  onData: (data: T) => void,
  onError: (error: string) => void,
) {
  const query = useLiveQuery<T | null>(token, path, null, { enabled });
  const callbacks = useRef({ onData, onError });
  callbacks.current = { onData, onError };
  useEffect(() => {
    if (query.data !== null) callbacks.current.onData(query.data);
  }, [query.data]);
  useEffect(() => {
    if (query.error) callbacks.current.onError(query.error);
  }, [query.error]);
  return query;
}
export function useLiveWorkspace(m: WorkspaceModel) {
  const chatFailure = useRef("");
  const token = m.session?.token;
  // A remote revoke ends authentication without discarding unsent work. A
  // routine access expiry can renew the same family and reconnect normally.
  useRealtimeSession(token, () => { void refreshAuthentication().catch(() => undefined); });
  useResult<{ user: SessionUser }>(
    token,
    "/api/auth/me",
    true,
    ({ user }) => {
      m.setSession((session) =>
        session && JSON.stringify(session.user) !== JSON.stringify(user)
          ? { ...session, user }
          : session,
      );
    },
    m.setError,
  );
  useResult<Overview>(
    token,
    "/api/dashboard/overview",
    true,
    m.setOverview,
    m.setError,
  );
  useResult<{ items: Ticket[] }>(
    token,
    "/api/tickets",
    true,
    (v) => m.setTickets(v.items),
    m.setError,
  );
  useResult<OperationsData>(
    token,
    "/api/operations?floorplans=omit&audit=omit",
    true,
    m.setOperations,
    m.setError,
  );
  // A link to a missing or inaccessible ticket shows "not found"; asking the
  // server for its thread only added a "no permission" error on top.
  const threadOpen =
    (m.isManagerShell
      ? m.managerScreen === "ticket-detail"
      : ["service", "chat"].includes(m.activeWorkspaceSection)) &&
    m.tickets.some((ticket) => ticket.id === m.selectedTicketId);
  useEffect(() => {
    m.setTicketComments([]);
    m.setTicketAttachments([]);
    m.setTicketHistory([]);
  }, [m.selectedTicketId]);
  useResult<{ items: TicketComment[] }>(
    token,
    `/api/tickets/${m.selectedTicketId}/comments`,
    !!m.selectedTicketId && threadOpen,
    (v) => m.setTicketComments(v.items),
    m.setError,
  );
  useResult<{ items: TicketAttachment[] }>(
    token,
    `/api/tickets/${m.selectedTicketId}/attachments`,
    !!m.selectedTicketId && threadOpen,
    (v) => m.setTicketAttachments(v.items),
    m.setError,
  );
  useResult<{ items: TicketHistoryEvent[] }>(
    token,
    `/api/tickets/${m.selectedTicketId}/history`,
    !!m.selectedTicketId && threadOpen,
    (v) => m.setTicketHistory(v.items),
    m.setError,
  );
  useEffect(() => m.setTenantDetail(null), [m.selectedTenantId]);
  const tenant = useResult<TenantDetail>(
    token,
    `/api/tenants/${m.selectedTenantId}/detail`,
    !!m.selectedTenantId &&
      !!m.overview?.tenants.length &&
      (m.isManagerShell
        ? m.managerScreen === "tenant-detail"
        : m.activeWorkspaceSection === "portfolio"),
    m.setTenantDetail,
    m.setError,
  );
  useEffect(
    () => m.setTenantDetailBusy(tenant.loading && !tenant.data),
    [tenant.loading, tenant.data],
  );
  useEffect(() => {
    if (!m.selectedTicketId) {
      m.setTicketComments([]);
      m.setTicketAttachments([]);
      m.setTicketHistory([]);
    }
    if (!m.selectedTenantId) m.setTenantDetail(null);
  }, [m.selectedTicketId, m.selectedTenantId]);
  useResult<{ items: ChecklistTemplate[] }>(
    token,
    "/api/checklist-templates",
    !!m.session && ["admin", "manager", "worker"].includes(m.session.user.role),
    (v) => m.setChecklistTemplates(v.items),
    m.setError,
  );
  const billing = m.isManagerShell && m.managerScreen === "billing" &&
    !!m.session && canAccessManagerScreen(m.session.user, "billing");
  const imports = m.isManagerShell && m.managerScreen === "import" &&
    !!m.session && canUseImport(m.session.user, m.overview);
  useResult<{ items: BillingInvoice[] }>(
    token,
    "/api/billing/invoices",
    billing,
    (v) => {
      m.setBillingInvoices(v.items);
      m.setSelectedBillingInvoiceId((current) =>
        v.items.some((i) => i.id === current)
          ? current
          : (v.items[0]?.id ?? ""),
      );
    },
    m.setError,
  );
  useResult<BillingReconciliation>(
    token,
    "/api/billing/reconciliation",
    billing,
    m.setBillingReconciliation,
    m.setError,
  );
  useResult<{ items: ImportBatch[] }>(
    token,
    "/api/import-batches",
    imports,
    (v) => m.setImportBatches(v.items),
    m.setError,
  );
  useResult<{ items: ImportApproval[] }>(
    token,
    "/api/import-approvals",
    imports,
    (v) => m.setImportApprovals(v.items),
    m.setError,
  );
  const chatEnabled =
    (m.isManagerShell
      ? m.managerScreen === "chat"
      : (m.isTenant && m.activeWorkspaceSection === "chat") ||
        (m.isWorker && m.activeWorkspaceSection === "service" && m.workerChatVisible)) &&
    (m.isWorker ? m.selectedChatTickets.length > 0 : !!m.selectedChatTenantId);
  const chatTargets = useMemo(
    () => chatEnabled ? chatQueryTickets(m.isWorker, m.selectedChatTickets, m.selectedChatTargetTicket) : [],
    [chatEnabled, m.isWorker, m.selectedChatTickets, m.selectedChatTargetTicket],
  );
  const path = chatHistoryPath(chatTargets);
  const chat = useLiveQuery<{ items: TicketComment[] } | null>(token, path, null, { enabled: !!path });
  useEffect(() => {
    const failure = chat.error;
    const previous = chatFailure.current;
    if (failure !== previous) {
      chatFailure.current = failure;
      if (failure) m.setError(failure);
      else if (previous) m.setError(current => current === previous ? "" : current);
    }
  }, [chat.error, m.setError]);
  useEffect(() => {
    m.setChatBusy(chat.loading && !chat.hasData);
  }, [chat.loading, chat.hasData, m.setChatBusy]);
  useEffect(() => {
    m.setChatMessages(chatMessagesForTickets(chatTargets, chat.data?.items ?? [], m.isTenant, m.session?.user.id));
  }, [chatTargets, chat.data, m.isTenant, m.session?.user.id, m.setChatMessages]);
}
