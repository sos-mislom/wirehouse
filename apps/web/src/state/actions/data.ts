import { canUseImport } from "../../shared/manager-screen-access";
import { startTransition } from "react";
import { useQueryClient } from "../../realtime/RealtimeContext";
import { assertProductRole } from "../../mobile-product";
import { clearSessionToken, storeSessionToken } from "../../platform/native";
import { getAccessToken } from "../../api/session";
import { completeActiveRead, isRequestCancelled, isTransientFailure, retryTransient } from "../../api/read-errors";
import {
  type BillingInvoice,
  type BillingReconciliation,
  type ImportApproval,
  type ImportBatch,
  type Overview,
  type SessionUser,
  type SystemReadiness,
  type Ticket,
} from "../../shared/types";
import type { WorkspaceBase } from "../types";

// The session is kept; only the server could not be reached right now.
export const SESSION_RESTORE_DEFERRED =
  "Сервер временно не отвечает. Вход сохранён — нажмите «Повторить подключение».";
export function useDataActions(
  deps: Pick<
    WorkspaceBase,
    | "overview"
    | "setOverview"
    | "setTickets"
    | "setSelectedTicketId"
    | "setBootstrapping"
    | "setError"
    | "setSession"
    | "setTicketComments"
    | "setTenantDetail"
    | "session"
    | "setImportBatches"
    | "setImportApprovals"
    | "setSystemReadiness"
    | "setBillingInvoices"
    | "setBillingReconciliation"
    | "setSelectedBillingInvoiceId"
  >,
) {
  const client = useQueryClient();
  const apiRequest = <T>(path: string, options: { token: string }) =>
    client.request<T>(options.token, path, true);
  const {
    overview,
    setOverview,
    setTickets,
    setSelectedTicketId,
    setBootstrapping,
    setError,
    setSession,
    setTicketComments,
    setTenantDetail,
    session,
    setImportBatches,
    setImportApprovals,
    setSystemReadiness,
    setBillingInvoices,
    setBillingReconciliation,
    setSelectedBillingInvoiceId,
  } = deps;
  const applyWorkspaceData = (
    nextOverview: Overview,
    nextTickets: Ticket[],
    preferredTicketId?: string,
  ) => {
    startTransition(() => {
      setOverview(nextOverview);
      setTickets(nextTickets);
      setSelectedTicketId((current) => {
        const candidate = preferredTicketId ?? current;
        if (nextTickets.some((ticket) => ticket.id === candidate)) {
          return candidate;
        }
        // A requested record that is missing or no longer visible stays
        // selected so the card can say so; silently opening another ticket
        // (often a closed one) made people act on the wrong record.
        if (candidate) return candidate;

        return (
          nextTickets.find(
            (ticket) => !["billing", "lease"].includes(ticket.category),
          )?.id ?? ""
        );
      });
    });
  };

  const fetchWorkspaceData = async (token: string) => {
    const me = await apiRequest<{ user: SessionUser }>("/api/auth/me", {
      token,
    });
    assertProductRole(me.user.role);
    const [nextOverview, nextTickets] = await Promise.all([
      apiRequest<Overview>("/api/dashboard/overview", { token }),
      apiRequest<{ items: Ticket[] }>("/api/tickets", { token }),
    ]);

    return {
      me,
      nextOverview,
      nextTickets: nextTickets.items,
    };
  };

  const hydrateSession = async (
    token: string,
    options: { silentAuthFailure?: boolean } = {},
  ) => {
    setBootstrapping(true);
    setError("");

    try {
      const { me, nextOverview, nextTickets } = await retryTransient(() =>
        fetchWorkspaceData(token),
      );
      storeSessionToken(token);
      setSession({
        token: getAccessToken() ?? token,
        user: me.user,
      });
      applyWorkspaceData(nextOverview, nextTickets);
    } catch (caughtError) {
      if (isRequestCancelled(caughtError)) return;
      const failure = caughtError as { status?: number; code?: string };
      const invalid =
        [401, 403].includes(failure.status ?? 0) ||
        failure.code === "PRODUCT_ROLE_MISMATCH";
      if (invalid) {
        clearSessionToken();
        setSession(null);
        setOverview(null);
        setTickets([]);
        setTicketComments([]);
        setTenantDetail(null);
      } else storeSessionToken(token);
      setError(
        options.silentAuthFailure && invalid
          ? ""
          : isTransientFailure(caughtError)
            ? SESSION_RESTORE_DEFERRED
            : caughtError instanceof Error
              ? caughtError.message
              : "Auth failed",
      );
    } finally {
      setBootstrapping(false);
    }
  };

  const refreshWorkspace = async (preferredTicketId?: string) => {
    if (!session) {
      return;
    }

    const [{ nextOverview }, { items }] = await Promise.all([
      apiRequest<Overview>("/api/dashboard/overview", {
        token: session.token,
      }).then((payload) => ({ nextOverview: payload })),
      apiRequest<{ items: Ticket[] }>("/api/tickets", {
        token: session.token,
      }),
    ]);

    applyWorkspaceData(nextOverview, items, preferredTicketId);
  };

  const loadImportBatches = async () => {
    if (!session || !canUseImport(session.user, overview)) {
      setImportBatches([]);
      return;
    }

    const result = await apiRequest<{ items: ImportBatch[] }>(
      "/api/import-batches",
      {
        token: session.token,
      },
    );
    setImportBatches(result.items);
  };

  const loadImportApprovals = async () => {
    if (!session || !canUseImport(session.user, overview)) {
      setImportApprovals([]);
      return;
    }

    const result = await apiRequest<{ items: ImportApproval[] }>(
      "/api/import-approvals",
      {
        token: session.token,
      },
    );
    setImportApprovals(result.items);
  };

  const loadSystemReadiness = async () => {
    if (!session || !["admin", "manager"].includes(session.user.role)) {
      setSystemReadiness(null);
      return;
    }

    const result = await apiRequest<SystemReadiness>("/api/system/readiness", {
      token: session.token,
    });
    setSystemReadiness(result);
  };

  const loadBillingInvoices = async () => {
    if (!session || !["admin", "manager"].includes(session.user.role)) {
      setBillingInvoices([]);
      setBillingReconciliation(null);
      return;
    }

    const [result, reconciliation] = await Promise.all([
      apiRequest<{ items: BillingInvoice[] }>("/api/billing/invoices", {
        token: session.token,
      }),
      apiRequest<BillingReconciliation>("/api/billing/reconciliation", {
        token: session.token,
      }),
    ]);
    setBillingInvoices(result.items);
    setBillingReconciliation(reconciliation);
    setSelectedBillingInvoiceId((current) =>
      result.items.some((invoice) => invoice.id === current)
        ? current
        : (result.items[0]?.id ?? ""),
    );
  };
  return {
    applyWorkspaceData,
    fetchWorkspaceData,
    hydrateSession,
    refreshWorkspace: (preferredTicketId?: string) =>
      completeActiveRead(() => refreshWorkspace(preferredTicketId)),
    loadImportBatches: () => completeActiveRead(loadImportBatches),
    loadImportApprovals: () => completeActiveRead(loadImportApprovals),
    loadSystemReadiness: () => completeActiveRead(loadSystemReadiness),
    loadBillingInvoices: () => completeActiveRead(loadBillingInvoices),
  };
}
