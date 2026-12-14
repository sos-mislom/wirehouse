import { ticketSourceForClient } from "../platform/client-platform";
import { localDay } from "../shared/calendar";
import { useRef, useState } from "react";
import type { z } from "zod";
import type { initialTicketPhoto } from "../../../../packages/contracts/src/ticket-catalog";
import { isMobileApp, mobileAllowsPhoneLogin } from "../mobile-product";
import { initialRoute } from "../navigation";
import { ticketStatusOptions } from "../projectData";
import { useWorkspaceViewState } from "../ui/useWorkspaceViewState";
import { parseOperationsRoute } from "../shared/operations-route";
import { parseAgendaRoute } from "../shared/agenda-route";
import { parseTicketFrom } from "../shared/ticket-route";
import { type OperationsData } from "../features/operations/shared";
import { documentCategoryOptions } from "../shared/navigation";
import {
  type AdminPanel,
  type BillingInvoice,
  type BillingReconciliation,
  type ChatMessage,
  type ChecklistTemplate,
  type ImportApproval,
  type ImportBatch,
  type ImportDraft,
  type ImportResult,
  type Lease,
  type LeaseDocument,
  type ManagerScreen,
  type Overview,
  type Section,
  type SessionUser,
  type SystemReadiness,
  type TenantDetail,
  type TenantDetailTab,
  type TenantOnboarding,
  type Ticket,
  type TicketAttachment,
  type TicketComment,
  type TicketFilter,
  type TicketHistoryEvent,
} from "../shared/types";

export function useWorkspaceState() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobileMenuButton = useRef<HTMLButtonElement>(null);
  const [session, setSession] = useState<{
    token: string;
    user: SessionUser;
  } | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [ticketComments, setTicketComments] = useState<TicketComment[]>([]);
  const [ticketAttachments, setTicketAttachments] = useState<
    TicketAttachment[]
  >([]);
  const [checklistTemplates, setChecklistTemplates] = useState<
    ChecklistTemplate[]
  >([]);
  const [selectedSection, setSelectedSection] = useState<Section>(
    (initialRoute.section as Section) || "overview",
  );
  const [managerScreen, setManagerScreen] = useState<ManagerScreen>(
    (initialRoute.screen as ManagerScreen) || "dashboard",
  );
  const [operationsRoute, setOperationsRoute] = useState(() =>
    parseOperationsRoute(initialRoute),
  );
  const [agendaRoute, setAgendaRoute] = useState(() =>
    parseAgendaRoute(initialRoute),
  );
  const [selectedPropertyId, setSelectedPropertyId] = useState(
    initialRoute.property || "",
  );
  const [selectedTenantId, setSelectedTenantId] = useState(
    initialRoute.tenant || "",
  );
  const [selectedUnitId, setSelectedUnitId] = useState(initialRoute.unit || "");
  const [selectedTicketId, setSelectedTicketId] = useState(
    initialRoute.ticket || "",
  );
  const [serviceRecordId, setServiceRecordId] = useState(
    initialRoute.serviceTicket || "",
  );
  const [readingNotification, setReadingNotification] = useState<{
    id: string;
    requestId: string;
  } | null>(null);
  const [accountingNotification, setAccountingNotification] = useState<{
    id: string;
    requestId: string;
  } | null>(null);
  const [documentNotification, setDocumentNotification] = useState<{
    id: string;
    requestId: string;
  } | null>(null);
  const [announcementNotification,setAnnouncementNotification]=useState<{id:string;requestId:string}|null>(null);
  const [handoverNotification,setHandoverNotification]=useState<{id:string;requestId:string}|null>(null);
  const [ticketNotification, setTicketNotification] = useState<{
    id: string;
    view: "work" | "discussion";
    requestId: string;
    message?: string;
    createdAt?: string;
  } | null>(null);
  const [ticketFrom, setTicketFrom] = useState(() =>
    parseTicketFrom(initialRoute.ticketFrom),
  );
  const [selectedChatTicketId, setSelectedChatTicketId] = useState("");
  const [billingInvoices, setBillingInvoices] = useState<BillingInvoice[]>([]);
  const [billingReconciliation, setBillingReconciliation] =
    useState<BillingReconciliation | null>(null);
  const [selectedBillingInvoiceId, setSelectedBillingInvoiceId] = useState("");
  const [tenantDetail, setTenantDetail] = useState<TenantDetail | null>(null);
  const [tenantDetailTab, setTenantDetailTab] = useState<TenantDetailTab>(
    (initialRoute.tab as TenantDetailTab) || "info",
  );
  const [ticketFilter, setTicketFilter] = useWorkspaceViewState<TicketFilter>(
    `wirehouse.ticket-status:${session?.user.id ?? ""}`,
    session?.user.role === "worker" ? "open" : "all",
    ["all", "open", ...ticketStatusOptions],
    "local",
  );
  const [ticketHistory, setTicketHistory] = useState<TicketHistoryEvent[]>([]);
  const [tenantSearch, setTenantSearch] = useState("");
  const [tenantRiskFilter, setTenantRiskFilter] = useState("all");
  const [unitTypeFilter, setUnitTypeFilter] = useState("all");
  const [unitStatusFilter, setUnitStatusFilter] = useState("all");
  const [unitRampFilter, setUnitRampFilter] = useState("all");
  const [leaseStageFilter, setLeaseStageFilter] = useState("all");
  const [leaseTermFilter, setLeaseTermFilter] = useState("all");
  const [ticketStatusDraft, setTicketStatusDraft] = useState<string>("new");
  const [ticketAssigneeDraft, setTicketAssigneeDraft] = useState("");
  const [adminPanel, setAdminPanel] = useState<AdminPanel>("property");
  const [editingAdmin, setEditingAdmin] = useState<
    Record<AdminPanel, string | null>
  >({
    property: initialRoute.editProperty || null,
    tenant: initialRoute.editTenant || null,
    unit: initialRoute.editUnit || null,
    lease: initialRoute.editLease || null,
  });
  const [bootstrapping, setBootstrapping] = useState(true);
  const [tenantConnectionOpen, setTenantConnectionOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"staff" | "tenant">(
    isMobileApp && mobileAllowsPhoneLogin ? "tenant" : "staff",
  );
  const [tenantOtpRequested, setTenantOtpRequested] = useState(false);
  const [staffAuthStep, setStaffAuthStep] = useState<
    "password" | "mfa" | "mfa-enroll" | "reset-request" | "reset-confirm"
  >("password");
  const [mfaToken, setMfaToken] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [tenantOnboarding, setTenantOnboarding] =
    useState<TenantOnboarding | null>(null);
  const [tenantDetailBusy, setTenantDetailBusy] = useState(false);
  const [selectedChatTenantId, setSelectedChatTenantId] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [workerChatVisible, setWorkerChatVisible] = useState(false);
  const editReturnScreen = useRef<ManagerScreen>(
    (initialRoute.returnScreen as ManagerScreen) || "dashboard",
  );
  const [operations, setOperations] = useState<OperationsData | null>(null);
  const [ticketView, setTicketView] = useWorkspaceViewState(
    `wirehouse.ticket-view:${session?.user.id ?? ""}`, "board", ["board", "table", "schedule"] as const, "local",
  );
  const hydratedEdit = useRef("");
  const [staffForm, setStaffForm] = useState({
    email: "",
    password: "",
  });
  const [staffMfaForm, setStaffMfaForm] = useState({
    code: "",
  });
  const [resetForm, setResetForm] = useState({
    email: "",
    code: "",
    password: "",
  });
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauthUrl: string;
    code: string;
    password: string;
  } | null>(null);
  const [tenantForm, setTenantForm] = useState({
    phone: "",
    otp: "",
  });
  const [propertyForm, setPropertyForm] = useState({
    name: "",
    address: "",
    totalArea: "",
    rentableArea: "",
    warehouseClass: "A",
    description: "",
  });
  const [tenantCreateForm, setTenantCreateForm] = useState({
    name: "",
    inn: "",
    contactName: "",
    phone: "",
    email: "",
    riskLevel: "medium",
  });
  const [unitForm, setUnitForm] = useState({
    floorId: "",
    propertyId: "",
    building: "",
    entrance: "",
    photoUrl: "",
    number: "",
    floor: "1",
    area: "",
    type: "warm",
    status: "vacant",
    temperatureRegime: "",
    ceilingHeight: "",
    hasRamp: true,
    hasGate: true,
  });
  const [unitSplitForm, setUnitSplitForm] = useState({
    number: "",
    area: "",
  });
  const [leaseForm, setLeaseForm] = useState({
    tenantId: "",
    unitId: "",
    contractNumber: "",
    stage: "draft",
    startDate: "",
    endDate: "",
    ratePerSqm: "",
    deposit: "0",
    indexationPct: "0",
  });
  const [ticketForm, setTicketForm] = useState<{
    unitId: string; category: string; priority: string; title: string; description: string;
    ticketTypeId: string | null;
    customFields: Record<string, string | number | boolean | null>;
    preferredVisit: { from: string; to: string } | null;
    initialComment: string;
    initialPhotos: z.infer<typeof initialTicketPhoto>[];
    equipmentId: string | null; serviceId: string | null;
    sourceChannel?: string;
  }>({
    unitId: "",
    category: "maintenance",
    priority: "medium",
    title: "",
    description: "",
    ticketTypeId: null,
    customFields: {},
    preferredVisit: null,
    initialComment: "",
    initialPhotos: [],
    equipmentId: null,
    serviceId: null,
    sourceChannel: ticketSourceForClient(),
  });
  const [ticketPhotoPending, setTicketPhotoPending] = useState(false);
  const [commentForm, setCommentForm] = useState<{
    content: string;
    audience: "internal" | "client";
  }>({
    content: "",
    audience: "internal",
  });
  const [tenantNoteForm, setTenantNoteForm] = useState({
    title: "",
    content: "",
  });
  const [tenantNoteFile, setTenantNoteFile] = useState<File | null>(null);
  const [expandedTenantNoteIds, setExpandedTenantNoteIds] = useState<
    Record<string, boolean>
  >({});
  const [chatDraft, setChatDraft] = useState<{
    content: string;
    audience: "internal" | "client";
  }>({
    content: "",
    audience: "internal",
  });
  const [billingPaymentForm, setBillingPaymentForm] = useState({
    amount: "",
    paidAt: localDay(),
    method: "bank_transfer",
    reference: "",
  });
  const [paymentProofForm, setPaymentProofForm] = useState({
    leaseId: "",
    amount: "",
    paidAt: localDay(),
    reference: "",
  });
  const [paymentProofFile, setPaymentProofFile] = useState<File | null>(null);
  const [documentPanelLease, setDocumentPanelLease] = useState<Lease | null>(
    null,
  );
  const [leaseDocuments, setLeaseDocuments] = useState<LeaseDocument[]>([]);
  const [documentUploadCategory, setDocumentUploadCategory] =
    useState<(typeof documentCategoryOptions)[number]>("lease");
  const [importResults, setImportResults] = useState<ImportResult[]>([]);
  const [importDrafts, setImportDrafts] = useState<ImportDraft[]>([]);
  const [importMode, setImportMode] = useState<"create" | "update" | "upsert">(
    "create",
  );
  const [importApprovals, setImportApprovals] = useState<ImportApproval[]>([]);
  const [importBatches, setImportBatches] = useState<ImportBatch[]>([]);
  const [systemReadiness, setSystemReadiness] =
    useState<SystemReadiness | null>(null);
  const [staffCreateForm, setStaffCreateForm] = useState({
    fullName: "",
    email: "",
    phone: "",
    password: "",
    role: "worker",
    propertyId: "",
  });
  const [launchForm, setLaunchForm] = useState({
    propertyName: "",
    address: "",
    totalArea: "",
    rentableArea: "",
    warehouseClass: "A",
    unitNumber: "",
    floor: "1",
    unitArea: "",
    unitType: "warm",
    temperatureRegime: "",
    ceilingHeight: "",
    tenantName: "",
    inn: "",
    contactName: "",
    phone: "",
    email: "",
    riskLevel: "medium",
    contractNumber: "",
    startDate: "",
    endDate: "",
    ratePerSqm: "",
    deposit: "0",
  });
  return {
    mobileNavOpen,
    setMobileNavOpen,
    mobileMenuButton,
    session,
    setSession,
    overview,
    setOverview,
    tickets,
    setTickets,
    ticketComments,
    setTicketComments,
    ticketAttachments,
    setTicketAttachments,
    checklistTemplates,
    setChecklistTemplates,
    selectedSection,
    setSelectedSection,
    managerScreen,
    setManagerScreen,
    operationsRoute,
    setOperationsRoute,
    agendaRoute,
    setAgendaRoute,
    selectedPropertyId,
    setSelectedPropertyId,
    selectedTenantId,
    setSelectedTenantId,
    selectedUnitId,
    setSelectedUnitId,
    selectedTicketId,
    setSelectedTicketId,
    serviceRecordId,
    setServiceRecordId,
    readingNotification,
    setReadingNotification,
    accountingNotification,
    setAccountingNotification,
    documentNotification,
    setDocumentNotification,
    announcementNotification,setAnnouncementNotification,
    handoverNotification,setHandoverNotification,
    ticketNotification,
    setTicketNotification,
    ticketFrom,
    setTicketFrom,
    selectedChatTicketId,
    setSelectedChatTicketId,
    billingInvoices,
    setBillingInvoices,
    billingReconciliation,
    setBillingReconciliation,
    selectedBillingInvoiceId,
    setSelectedBillingInvoiceId,
    tenantDetail,
    setTenantDetail,
    tenantDetailTab,
    setTenantDetailTab,
    ticketFilter,
    setTicketFilter,
    ticketHistory,
    setTicketHistory,
    tenantSearch,
    setTenantSearch,
    tenantRiskFilter,
    setTenantRiskFilter,
    unitTypeFilter,
    setUnitTypeFilter,
    unitStatusFilter,
    setUnitStatusFilter,
    unitRampFilter,
    setUnitRampFilter,
    leaseStageFilter,
    setLeaseStageFilter,
    leaseTermFilter,
    setLeaseTermFilter,
    ticketStatusDraft,
    setTicketStatusDraft,
    ticketAssigneeDraft,
    setTicketAssigneeDraft,
    adminPanel,
    setAdminPanel,
    editingAdmin,
    setEditingAdmin,
    bootstrapping,
    setBootstrapping,
    tenantConnectionOpen,
    setTenantConnectionOpen,
    authMode,
    setAuthMode,
    tenantOtpRequested,
    setTenantOtpRequested,
    staffAuthStep,
    setStaffAuthStep,
    mfaToken,
    setMfaToken,
    notice,
    setNotice,
    error,
    setError,
    busyAction,
    setBusyAction,
    tenantOnboarding,
    setTenantOnboarding,
    tenantDetailBusy,
    setTenantDetailBusy,
    selectedChatTenantId,
    setSelectedChatTenantId,
    chatMessages,
    setChatMessages,
    chatBusy,
    setChatBusy,
    workerChatVisible,
    setWorkerChatVisible,
    editReturnScreen,
    operations,
    setOperations,
    ticketView,
    setTicketView,
    hydratedEdit,
    staffForm,
    setStaffForm,
    staffMfaForm,
    setStaffMfaForm,
    resetForm,
    setResetForm,
    totpSetup,
    setTotpSetup,
    tenantForm,
    setTenantForm,
    propertyForm,
    setPropertyForm,
    tenantCreateForm,
    setTenantCreateForm,
    unitForm,
    setUnitForm,
    unitSplitForm,
    setUnitSplitForm,
    leaseForm,
    setLeaseForm,
    ticketForm,
    setTicketForm,
    ticketPhotoPending,
    setTicketPhotoPending,
    commentForm,
    setCommentForm,
    tenantNoteForm,
    setTenantNoteForm,
    tenantNoteFile,
    setTenantNoteFile,
    expandedTenantNoteIds,
    setExpandedTenantNoteIds,
    chatDraft,
    setChatDraft,
    billingPaymentForm,
    setBillingPaymentForm,
    paymentProofForm,
    setPaymentProofForm,
    paymentProofFile,
    setPaymentProofFile,
    documentPanelLease,
    setDocumentPanelLease,
    leaseDocuments,
    setLeaseDocuments,
    documentUploadCategory,
    setDocumentUploadCategory,
    importResults,
    setImportResults,
    importDrafts,
    setImportDrafts,
    importMode,
    setImportMode,
    importApprovals,
    setImportApprovals,
    importBatches,
    setImportBatches,
    systemReadiness,
    setSystemReadiness,
    staffCreateForm,
    setStaffCreateForm,
    launchForm,
    setLaunchForm,
  };
}
export type WorkspaceState = ReturnType<typeof useWorkspaceState>;
