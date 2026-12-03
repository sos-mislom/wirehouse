import { useEffect, useRef } from "react";
import {
  useLiveBatch,
  useLiveQuery,
  useQueryClient,
  useRealtimeSession,
} from "../realtime/RealtimeContext";
import type { WorkspaceModel } from "./useWorkspaceModel";
import type { OperationsData } from "../features/operations/shared";
import { refreshAuthentication } from "../api/session";
import { chatQueryTickets, chatMessagesFromSnapshots } from "../shared/chat-query-plan";
import { canAccessManagerScreen } from "../shared/manager-screen-access";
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
  SystemReadiness,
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
  const token = m.session?.token,
    client = useQueryClient();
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
    "/api/operations?floorplans=omit",
    true,
    m.setOperations,
    m.setError,
  );
  const threadOpen = m.isManagerShell
    ? m.managerScreen === "ticket-detail"
    : ["service", "chat"].includes(m.activeWorkspaceSection);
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
    !!m.session && canAccessManagerScreen(m.session.user, "import");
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
  useResult<SystemReadiness>(
    token,
    "/api/system/readiness",
    imports,
    m.setSystemReadiness,
    m.setError,
  );
  const chatEnabled =
    (m.isManagerShell
      ? m.managerScreen === "chat"
      : (m.isTenant && m.activeWorkspaceSection === "chat") ||
        (m.isWorker && m.activeWorkspaceSection === "service" && m.workerChatVisible)) &&
    (m.isWorker ? m.selectedChatTickets.length > 0 : !!m.selectedChatTenantId);
  const chatTargets = chatQueryTickets(m.isWorker, m.selectedChatTickets, m.selectedChatTargetTicket);
  const paths = chatEnabled
    ? chatTargets.map((t) => `/api/tickets/${t.id}/comments`)
    : [];
  const revision = useLiveBatch(token, paths),
    pathsKey = JSON.stringify(paths);
  useEffect(() => {
    const reportFailure = (failure: string) => {
      if (failure === chatFailure.current) return;
      const previous = chatFailure.current;
      chatFailure.current = failure;
      if (failure) m.setError(failure);
      else if (previous) m.setError(current => current === previous ? "" : current);
    };
    if (!token || !paths.length) {
      reportFailure("");
      m.setChatMessages([]);
      m.setChatBusy(false);
      return;
    }
    const snapshots = paths.map((path) =>
      client.snapshot<{ items: TicketComment[] }>(token, path),
    );
    m.setChatBusy(
      snapshots.every((s) => !s.data) && snapshots.some((s) => s.loading),
    );
    const failure = snapshots.find(snapshot => snapshot.error)?.error;
    reportFailure(failure ?? "");
    m.setChatMessages(chatMessagesFromSnapshots(chatTargets, snapshots, m.isTenant));
  }, [token, pathsKey, revision, m.isTenant]);
}
