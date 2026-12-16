import { createConfirmations } from "./services/confirmations.js";
import { attachRealtime } from "./realtime/server.js";
import { createBusinessWorkflowRoutes } from "./routes/business-workflows.js";
import { createDocumentsRegistryRoutes } from "./routes/documents-registry.js";
import {createOpenApiRoutes} from "./routes/openapi.js";
import { retryExchange } from "./domain/exchange-worker.js";
import { createContextAccessRoutes } from "./routes/context-access.js";
import { createTicketCatalogRoutes } from "./routes/ticket-catalog.js";
import {createTicketOversightRoutes} from "./routes/ticket-oversight.js";
import {overdueTicketFacts} from "./domain/ticket-sla.js";
import { createAccountingRoutes } from "./routes/accounting.js";
import { createMaintenanceImportRoutes } from "./routes/maintenance-import.js";
import fs from "node:fs";
import { createApiServer } from "./http/server-transport.js";
import { createAgendaRoutes } from "./routes/agenda.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createBillingRoutes } from "./routes/billing.js";
import { createDashboardRoutes } from "./routes/dashboard.js";
import { createPushRoutes } from "./routes/push.js";
import { createPushService, readPushConfig } from "./services/push.js";
import { createExportsRoutes } from "./routes/exports.js";
import { createImportsRoutes } from "./routes/imports.js";
import { createLeasesRoutes } from "./routes/leases.js";
import { createOperationsRoutes } from "./routes/operations.js";
import { createAnnouncementRoutes } from './routes/announcements.js';
import { createEquipmentHierarchyRoutes } from './routes/equipment-hierarchy.js';
import { createPlatformRoutes } from "./routes/platform.js";
import { createHandoverRoutes } from "./routes/handover.js";
import { createFloorplanPreviewRoutes } from "./routes/floorplan-preview.js";
import { createPropertiesRoutes } from "./routes/properties.js";
import { createSystemRoutes } from "./routes/system.js";
import { createObservabilityRoutes } from "./routes/observability.js";
import { createOperationalMonitor } from "./services/operational-monitor.js";
import { startMetricsServer } from "./services/prometheus.js";
import {createBackgroundJobsService} from './services/background-jobs.js';
import {createBackgroundJobsRoutes} from './routes/background-jobs.js';
import {createIndexedSearchRoutes} from './routes/indexed-search.js';
import {createReportExportRoutes} from './routes/report-exports.js';
import { createTenantsRoutes } from "./routes/tenants.js";
import { createTicketsRoutes } from "./routes/tickets.js";
import { createUnitsRoutes } from "./routes/units.js";
import { createUsersRoutes } from "./routes/users.js";
import { createAccessService } from "./services/access.js";
import { createBotsService } from "./services/bots.js";
import { createDeliveryService } from "./services/delivery.js";
import { createDocumentsService } from "./services/documents.js";
import { createDomainUtilsService } from "./services/domain-utils.js";
import { createExportsService } from "./services/exports.js";
import { createImportsService } from "./services/imports.js";
import { createNormalizersService } from "./services/normalizers.js";
import { createNotificationsService } from "./services/notifications.js";
import { createNotificationSettingsRoutes } from "./routes/notification-settings.js";
import { createAuthSessionsService } from "./services/auth-sessions.js";
import { createAuthChallenges } from "./services/auth-challenges.js";
import { createQueriesService } from "./services/queries.js";
import { createSpreadsheetService } from "./services/spreadsheet.js";
import { createStorageUtilsService } from "./services/storage-utils.js";

import { runMaintenance } from "./operations.js";

import { config } from "./config.js";
import { openDatabase } from "./persistence/database.js";
import { floorplanReadFor, isInboxRead, readCollectionsFor } from "./persistence/read-profiles.js";
import { PostgresTtlStore } from "./infrastructure/postgres-ttl-store.js";
import { bufferedResponse } from "./http/buffered-response.js";
import { canonicalizeApiUrl, currentRequestTrace, safeTraceCode, withRequestTrace } from "./http/request-trace.js";
import { preloadBody } from "./http/body.js";
import {
  authorizeIdempotentReplay,
  idempotencyFor,
  idempotencyKeyFor,
} from "./http/idempotency.js";
import { createFileStorage } from "./file-storage.js";
import {validateGuardedUploadedFile} from "./services/file-scanner.js";
import {businessError} from "./domain/accounting.js";
import { RedisTtlStore } from "./infrastructure/ttl-store.js";

const db = await openDatabase(config);
const operationalMonitor = createOperationalMonitor({ db });
const backgroundJobs=createBackgroundJobsService(db);
const importApprovalThreshold = Number.parseInt(
  process.env.IMPORT_APPROVAL_THRESHOLD ?? "25",
  10,
);
const storageDriver = createFileStorage(config);
const fileStorage = {
  ...storageDriver,
  put:async(file)=>{
    await validateGuardedUploadedFile(db,{content:file.content,mimeType:file.contentType});
    if(await storageDriver.exists({key:file.key}))throw businessError("Файл уже существует",409,"FILE_ALREADY_EXISTS");
    try{await storageDriver.put(file);}catch(error){await storageDriver.delete({key:file.key}).catch(()=>{});throw error;}
    // A failed SQL COMMIT must also remove the newly generated file. This
    // callback deliberately uses the driver directly, outside afterCommit.
    db.afterRollback(()=>storageDriver.delete({key:file.key}));
  },
  // Never remove a referenced file before the metadata deletion is committed.
  delete: (file) => db.afterCommit(() => storageDriver.delete(file)),
};
if (fileStorage.driver === "local") {
  fs.mkdirSync(config.documentStoragePath, { recursive: true });
  fs.mkdirSync(config.ticketAttachmentStoragePath, { recursive: true });
}

const createChallengeStore = (namespace) =>
  config.redisUrl
    ? new RedisTtlStore(namespace, config.redisUrl, config.redisCliBin)
    : new PostgresTtlStore(namespace, db);
const otpStore = createChallengeStore("warehouse:otp");
const mfaChallengeStore = createChallengeStore("warehouse:mfa");
const chatContextStore = createChallengeStore("warehouse:chat-context");
const chatContextTtlMs = 30 * 24 * 60 * 60 * 1000;

const {
  validateRequired,
  activeLeaseStages,
  sumBy,
  priorityWeights,
  notificationToneWeights,
  statusLabels,
  translateStatus,
  roleWeights,
  collectionWeights,
  startOfMonth,
  addMonths,
  toIsoDay,
  createOtpCode,
  normalizePhoneKey,
  normalizeWhatsAppPhone,
  getMappedValue,
  formatMonthLabel,
  roundMetric,
  money,
  daysUntilIso,
  compareByDateDesc,
  compareNotifications,
} = createDomainUtilsService({});
const {
  coerceBoolean,
  normalizeProperty,
  normalizeUnit,
  normalizeTenant,
  normalizeTenantNote,
  normalizeTenantNoteAttachment,
  normalizeLease,
  normalizeTicket,
  normalizeTicketComment,
  normalizeTicketHistory,
  normalizeLeaseDocument,
  normalizeBillingInvoice,
  normalizeBillingPayment,
  normalizeImportBatch,
  normalizeImportApproval,
  normalizeMeterReading,
  normalizeTicketAttachment,
  sanitizeUser,
  normalizeNotification,
} = createNormalizersService({ db });
const authSessions=createAuthSessionsService({db,config,sanitizeUser});
const authChallenges=createAuthChallenges({db,config,otpStore,mfaChallengeStore});
const {
  buildLeaseRevenueRows,
  buildFinanceSummary,
  buildNotifications,
  totalsSafe,
  buildTeamSummary,
  buildExportQueue,
  getScopedLease,
  getScopedBillingInvoices,
  getScopedBillingInvoice,
  buildBillingReconciliation,
  getScopedMeterReadings,
  buildScopedCollections,
  buildDashboardResponse,
  getScopedTickets,
  getTicketForUser,
  getTenantForUser,
  canUseUnit,
  hydrateTicket,
  hydrateTicketComment,
  buildTenantMeters,
  buildTenantLedgerPayments,
  buildTenantLedgerMeters,
  buildTenantNotes,
  buildTenantRisks,
  buildTenantDetailResponse,
} = createQueriesService({
  activeLeaseStages,
  db,
  sumBy,
  roundMetric,
  addMonths,
  startOfMonth,
  formatMonthLabel,
  money,
  priorityWeights,
  daysUntilIso,
  compareNotifications,
  roleWeights,
  compareByDateDesc,
  normalizeBillingInvoice,
  normalizeBillingPayment,
  normalizeMeterReading,
  normalizeProperty,
  normalizeUnit,
  normalizeLease,
  normalizeTenant,
  normalizeNotification,
  normalizeTicket,
  normalizeTicketComment,
  translateStatus,
  notificationToneWeights,
  normalizeTenantNote,
});
const {
  json,
  ok,
  created,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  serviceUnavailable,
  safeCheck,
  getBearerToken,
  authenticate,
  prepareAuthentication,
  requireAuth,
  requirePortfolioWriteAccess,
  buildSystemReadiness,
  canAccessProperty,
  requirePropertyScope,
  propertyIdForUnit,
  requireUnitScope,
  requireLeaseScope,
  requireLeaseDocumentAccess,
  requireTenantScope,
} = createAccessService({
  db,
  fileStorage,
  buildScopedCollections,
  getScopedLease,
  authSessions,
});
const {
  timeoutSignal,
  fetchJson,
  encodeEmailHeader,
  smtpRead,
  smtpCommand,
  createSmtpSocket,
  sendEmail,
  sendTelegramText,
  answerTelegramCallback,
  sendVkText,
  downloadUrlBuffer,
  extractTelegramMedia,
  downloadTelegramMedia,
  extractVkMedia,
  isCompletionText,
  sendWhatsAppOtp,
} = createDeliveryService({ normalizeWhatsAppPhone, db });
const confirmations = createConfirmations({
  db, config, authChallenges, createOtpCode, normalizePhoneKey, getMappedValue,
  sendTelegramText, sendVkText, sendWhatsAppOtp, sendEmail,
});
const notificationPush = createPushService({
  config: readPushConfig(),
  listDevices: (userIds) => db.listPushDevices(userIds),
  isDeviceActive:device=>db.isPushDeviceActive(device),
  deleteDevices: (tokens) => db.deletePushDevices(tokens),
});
const {
  getNotificationRecipientUsers,
  getNotificationEmailForUser,
  dispatchNotification,
  notifyTicketEvent,
  notifyReadingEvent,
  notifyStatementChanges,
  notifyDocumentChanges,
  notifyAnnouncement,
  drainNotificationDeliveries,
} = createNotificationsService({
  db,
  sendEmail,
  push: notificationPush,
  backgroundJobs,
});
const {
  excelXmlEscape,
  excelSheetName,
  excelCell,
  excelRow,
  tableRows,
  excelWorksheet,
  buildExcelWorkbook,
  buildXlsxWorkbook,
  excelFile,
  decodeXmlEntities,
  normalizeImportHeader,
  parseSpreadsheetRows,
  parseDelimitedRows,
  parseXlsxRows,
  parseImportRows,
  rowsToObjects,
} = createSpreadsheetService({});
const {
  sanitizeFilename,
  documentPathFor,
  ticketAttachmentPathFor,
  ensureDocumentWithinStorage,
  ensureTicketAttachmentWithinStorage,
  inferMediaType,
} = createStorageUtilsService({ fileStorage });
const {
  buildExportFile,
  buildBillingInvoiceExportFile,
  buildBillingClosingPackFile,
  buildUnitExportFile,
  buildImportTemplateFile,
  buildBillingReconciliationFile,
} = createExportsService({
  activeLeaseStages,
  sumBy,
  roundMetric,
  excelFile,
  excelRow,
  tableRows,
  buildFinanceSummary,
  db,
  normalizeBillingInvoice,
  normalizeBillingPayment,
  normalizeMeterReading,
  sanitizeFilename,
  buildBillingReconciliation,
});
const {
  findByIdOrName,
  buildImportReportWorkbook,
  requireImportFields,
  compactImportPayload,
  uniqueImportMatch,
  getImportAction,
  formatImportValue,
  importValuesEqual,
  buildImportChanges,
  runImport,
  buildImportBatchAuditFile,
} = createImportsService({
  normalizeImportHeader,
  excelFile,
  tableRows,
  excelRow,
  rowsToObjects,
  parseImportRows,
  db,
  normalizeProperty,
  normalizeTenant,
  normalizeUnit,
  normalizeLease,
  normalizeBillingInvoice,
  normalizeBillingPayment,
  normalizeImportBatch,
});
const {
  tenantOnboardingPayload,
  chatContextKey,
  buildTenantChatContexts,
  getSelectedChatContext,
  setSelectedChatContext,
  telegramContextKeyboard,
  vkContextKeyboard,
  sendChatContextChoice,
  handleChatContextSelection,
  parseTelegramPhone,
  handleTelegramWebhook,
  createCrossChannelTenantMessage,
  resolveBotTicketTarget,
  persistBotTicketAttachment,
  handleBotMediaMessage,
  handleBotWorkerTextCommand,
  buildOutboundTicketMessage,
  deliverTicketCommentToTenant,
  handleVkWebhook,
} = createBotsService({
  db,
  chatContextStore,
  chatContextTtlMs,
  sendTelegramText,
  sendVkText,
  serviceUnavailable,
  forbidden,
  answerTelegramCallback,
  ok,
  extractTelegramMedia,
  normalizePhoneKey,
  sanitizeFilename,
  ticketAttachmentPathFor,
  ensureTicketAttachmentWithinStorage,
  fileStorage,
  inferMediaType,
  downloadTelegramMedia,
  downloadUrlBuffer,
  isCompletionText,
  extractVkMedia,
});
const { escapeHtml, buildLeaseDocumentHtml } = createDocumentsService({});

const systemRoute = createSystemRoutes({
    ok,
    db,
    fileStorage,
    otpStore,
    mfaChallengeStore,
    requireAuth,
    forbidden,
    buildSystemReadiness,
    tenantOnboardingPayload,
    handleTelegramWebhook,
    handleVkWebhook,
  });
const routes = [
  systemRoute,
  createReportExportRoutes({db,requireAuth,ok,json}),
  createNotificationSettingsRoutes({ db, requireAuth, ok, json, pushAvailable: notificationPush.enabled }),
  createAuthRoutes({
    authSessions,
    authChallenges,
    authenticate,
    json,
    validateRequired,
    badRequest,
    db,
    unauthorized,
    ok,
    sanitizeUser,
    confirmations,
    serviceUnavailable,
    normalizePhoneKey,
    notFound,
    requireAuth,
    forbidden,
  }),
  createAgendaRoutes({ requirePortfolioWriteAccess, db, ok }),
  createContextAccessRoutes({ db, requireAuth, ok, json }),
  createHandoverRoutes({ db, requireAuth, ok, json, dispatchNotification, fileStorage }),
  createFloorplanPreviewRoutes({ db, requireAuth, ok, json }),
  createTicketCatalogRoutes({db,requireAuth,ok,json}),
  createTicketOversightRoutes({db,requireAuth,ok,json}),
  createBusinessWorkflowRoutes({
    db,
    requireAuth,
    ok,
    json,
    notifyTicketEvent,
    notifyReadingEvent,
    fileStorage,
    sanitizeFilename,
  }),
  createDocumentsRegistryRoutes({
    db,
    requireAuth,
    ok,
    json,
    fileStorage,
    sanitizeFilename,
    documentAccessSecret: config.jwtSecret,
    isSessionActive: authSessions.isSessionActive,
    notifyDocumentChanges,
    exchangeEnvironment: config.exchangeEnvironment,
  }),
  createPushRoutes({ db, requireAuth, ok }),
  createDashboardRoutes({
    requireAuth,
    ok,
    buildDashboardResponse,
    notFound,
    db,
  }),
  createExportsRoutes({
    requireAuth,
    buildScopedCollections,
    getScopedTickets,
    buildExportFile,
    notFound,
    buildUnitExportFile,
  }),
  createBillingRoutes({
    requireAuth,
    forbidden,
    getScopedBillingInvoice,
    notFound,
    buildBillingInvoiceExportFile,
    buildBillingClosingPackFile,
    ok,
    buildBillingReconciliation,
    buildBillingReconciliationFile,
    getScopedBillingInvoices,
    db,
    normalizeBillingPayment,
    getScopedMeterReadings,
    requirePortfolioWriteAccess,
    validateRequired,
    badRequest,
    buildScopedCollections,
    created,
    normalizeMeterReading,
    getScopedLease,
    normalizeBillingInvoice,
  }),
  createImportsRoutes({
    requireAuth,
    forbidden,
    buildImportTemplateFile,
    notFound,
    validateRequired,
    badRequest,
    importApprovalThreshold,
    runImport,
    db,
    ok,
    normalizeImportApproval,
    conflict,
    normalizeImportBatch,
    buildImportBatchAuditFile,
  }),
  createMaintenanceImportRoutes({ requireAuth, ok, db, json }),
  createPlatformRoutes({ requireAuth, ok, db, json }),
  createAccountingRoutes({
    requireAuth,
    ok,
    db,
    json,
    getScopedLease,
    exchangeEnvironment: config.exchangeEnvironment,
    notifyStatementChanges,
  }),
  createAnnouncementRoutes({requireAuth,ok,db,json}),
  createEquipmentHierarchyRoutes({requireAuth,ok,db,json}),
  createOperationsRoutes({ requireAuth, ok, db, created, notFound, json, notifyAnnouncement }),
  createUsersRoutes({
    requirePortfolioWriteAccess,
    validateRequired,
    badRequest,
    forbidden,
    db,
    created,
    sanitizeUser,
    conflict,
  }),
  createPropertiesRoutes({
    requireAuth,
    buildScopedCollections,
    ok,
    requirePortfolioWriteAccess,
    validateRequired,
    badRequest,
    forbidden,
    db,
    created,
    normalizeProperty,
    requirePropertyScope,
    notFound,
    conflict,
  }),
  createUnitsRoutes({
    requireAuth,
    buildScopedCollections,
    db,
    normalizeUnit,
    ok,
    requirePortfolioWriteAccess,
    validateRequired,
    badRequest,
    requirePropertyScope,
    created,
    conflict,
    requireUnitScope,
    notFound,
  }),
  createTenantsRoutes({
    requireAuth,
    buildScopedCollections,
    ok,
    requirePortfolioWriteAccess,
    validateRequired,
    badRequest,
    db,
    created,
    normalizeTenant,
    conflict,
    getTenantForUser,
    notFound,
    buildTenantDetailResponse,
    normalizeTenantNote,
    normalizeTenantNoteAttachment,
    forbidden,
    sanitizeFilename,
    documentPathFor,
    ensureDocumentWithinStorage,
    fileStorage,
    requireTenantScope,
  }),
  createLeasesRoutes({
    requireAuth,
    buildScopedCollections,
    ok,
    requirePortfolioWriteAccess,
    validateRequired,
    badRequest,
    requireUnitScope,
    db,
    created,
    normalizeLease,
    conflict,
    requireLeaseDocumentAccess,
    buildLeaseDocumentHtml,
    normalizeLeaseDocument,
    forbidden,
    sanitizeFilename,
    documentPathFor,
    ensureDocumentWithinStorage,
    fileStorage,
    notFound,
    requireLeaseScope,
  }),
  createTicketsRoutes({
    requireAuth,
    getScopedTickets,
    ok,
    validateRequired,
    badRequest,
    canUseUnit,
    forbidden,
    db,
    hydrateTicket,
    normalizeTicket,
    notifyTicketEvent,
    priorityWeights,
    created,
    conflict,
    getTicketForUser,
    notFound,
    normalizeTicketComment,
    deliverTicketCommentToTenant,
    hydrateTicketComment,
    normalizeTicketAttachment,
    sanitizeFilename,
    ticketAttachmentPathFor,
    ensureTicketAttachmentWithinStorage,
    fileStorage,
    inferMediaType,
    normalizeTicketHistory,
    translateStatus,
  }),
];

const openApiRoute=createOpenApiRoutes();
const observabilityRoute = createObservabilityRoutes({ db, monitor: operationalMonitor, requireAuth, ok, json });
const backgroundJobsRoute=createBackgroundJobsRoutes({db,requireAuth,ok,json});
const indexedSearchRoute=createIndexedSearchRoutes({db,requireAuth,ok,json});
const server = createApiServer(withRequestTrace(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    canonicalizeApiUrl(request, url);
    const pathname = url.pathname;
    const method = request.method ?? "GET";
    // Public authentication endpoints may be handled by systemRoute before the
    // login router. Apply the same explicit origin policy before either route.
    if(pathname.startsWith("/api/auth/"))authSessions.transport.configureCors(request,response);

    if (method === "OPTIONS") {
      if(pathname.startsWith("/api/auth/")){
        authSessions.transport.assertOrigin(request);
        authSessions.transport.configureCors(request,response);
      }
      response.writeHead(204, {
        "Access-Control-Allow-Origin": response.getHeader("Access-Control-Allow-Origin")??"*",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, Idempotency-Key, X-CSRF-Token, X-Trace-ID",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      });
      response.end();
      return;
    }

    if(await openApiRoute(request,response,url))return;
    if (pathname === "/health" && method === "GET") {
      await systemRoute(request, response, url);
      return;
    }
    if (pathname === "/api/realtime/state" && method === "GET") {
      const token = String(request.headers.authorization ?? "").replace(
        /^Bearer /,
        "",
      );
      response.setHeader("Cache-Control", "no-store");
      ok(response, await realtime.state(token));
      return;
    }
    await preloadBody(request);
    if ((pathname === "/api/diagnostics" && method === "POST") || ((pathname === "/api/system/observability"||pathname==='/api/background-jobs'||pathname==='/api/search') && method === "GET")) {
      const pending = bufferedResponse(response);
      await db.operationalScope({ readOnly: method === "GET" }, async () => {
        await prepareAuthentication(request);
        if(pathname==='/api/search')await indexedSearchRoute(request,pending,url);
        else if(pathname==='/api/background-jobs')await backgroundJobsRoute(request,pending,url);
        else await observabilityRoute(request, pending, url);
      });
      pending.flush();
      return;
    }
    const pending = bufferedResponse(response);
    if(pathname.startsWith("/api/auth/"))authSessions.transport.configureCors(request,pending);
    const idempotencyKey = idempotencyKeyFor(request, method, url);
    const reportRead=method==='POST'&&/^\/api\/reports\/[^/]+\/export$/.test(pathname);
    const inboxRecipient = method === "GET" && isInboxRead(pathname) ? async () => {
      await prepareAuthentication(request);
      return authenticate(request)?.id ?? null;
    } : undefined;
    await db.requestScope(
      {
        inboxRecipient,
        readOnly: method === "GET" || method === "HEAD" || reportRead,
        operationsView: method === "GET" && pathname === "/api/operations",
        floorplanRead: method === "GET" ? floorplanReadFor(pathname, url.searchParams) : undefined,
        collections:
          method === "GET" || method === "HEAD"
            ? readCollectionsFor(pathname, url.searchParams)
            : undefined,
        source: `${method} ${pathname}`,
      },
      async () => {
        if (!inboxRecipient) await prepareAuthentication(request);
        // Authenticate every attempt against the current user and route
        // permissions, including cached replies from an earlier session.
        const actor = idempotencyKey ? requireAuth(request, pending) : null;
        if (idempotencyKey && !actor) return;
        const idempotency = actor
          ? idempotencyFor(request, method, url, actor.id)
          : null;
        if (idempotency) {
          const saved = await db.findIdempotentResponse(
            idempotency.scope,
            idempotency.key,
          );
          if (saved) {
            if (saved.request_hash !== idempotency.requestHash)
              json(pending, 422, {
                error:
                  "Ключ повтора уже использован для другого запроса. Обновите страницу и повторите действие.",
                code: "IDEMPOTENCY_KEY_REUSED",
              });
            else {
              authorizeIdempotentReplay(db, actor, request, url, saved.body);
              pending.writeHead(saved.status, {
                ...saved.headers,
                "Idempotent-Replayed": "true",
              });
              pending.end(saved.body);
            }
            return;
          }
        }
        let handled = false;
        for (const route of routes) {
          if (await route(request, pending, url)) {
            handled = true;
            break;
          }
        }
        if (!handled) notFound(pending);
        if (method === "GET" && pending.statusCode === 200 && startupReads.has(pathname) && authenticate(request)) {
          const { epoch, revision } = await db.realtimeState();
          pending.setHeader("X-Workspace-Revision", `${epoch}:${revision}`);
        }
        // Saved in the same transaction: if the command rolls back, so does this.
        if (
          idempotency &&
          pending.statusCode >= 200 &&
          pending.statusCode < 300 &&
          typeof pending.body === "string"
        )
          await db.saveIdempotentResponse({
            ...idempotency,
            status: pending.statusCode,
            headers: pending.headers,
            body: pending.body,
          });
      },
    );
    pending.flush();
  } catch (error) {
    console.error("warehouse-api error", {
      code: safeTraceCode(error.code, "REQUEST_FAILED"),
      requestId: currentRequestTrace()?.requestId,
      trace_id: currentRequestTrace()?.traceId,
    });
    if (["23505", "23503", "23514", "23P01"].includes(error.code)) {
      json(response, 409, {
        error:
          "Изменение нарушает связи или уникальность данных. Обновите страницу и проверьте запись.",
        code: "DATA_CONFLICT",
      });
      return;
    }
    if (
      ["55P03", "57014", "57P01", "ECONNREFUSED", "ECONNRESET"].includes(
        error.code,
      )
    ) {
      json(response, 503, {
        error: "Хранилище временно занято или недоступно. Повторите запрос.",
        code: "DATABASE_UNAVAILABLE",
      });
      return;
    }
    const status = error.status ?? (error instanceof SyntaxError ? 400 : 500);
    json(response, status, {
      error: status >= 500 ? "Внутренняя ошибка сервера"
        : error instanceof SyntaxError ? "Некорректный формат данных" : error.message,
      code: safeTraceCode(error.code, status >= 500 ? "INTERNAL_ERROR" : "REQUEST_ERROR"),
      ...(status < 500 && error.fields ? { fields: error.fields } : {}),
    });
  }
}));

const startupReads = new Set([
  "/api/auth/me", "/api/dashboard/overview", "/api/tickets",
  "/api/operations", "/api/checklist-templates",
]);
const realtime = attachRealtime(server, {
  db,
  databaseUrl: config.databaseUrl,
  jwtSecret: config.jwtSecret,
});

let maintenanceRunning;
const performMaintenance = () => {
  if (maintenanceRunning) return maintenanceRunning;
  maintenanceRunning = backgroundJobs.run('maintenance',()=>db
    .requestScope({ readOnly: false }, async () => {
      runMaintenance(db);
      for(const {ticket,fact} of overdueTicketFacts(db))await notifyTicketEvent({ticket,type:"ticket_sla_breached",title:`${ticket.number} · Нарушен срок`,message:fact.clock==="reaction"?"Истёк срок первого ответа":"Истёк срок выполнения",tone:"warning",includeTenant:false,audience:"internal"});
      retryExchange(db, config.exchangeEnvironment);
      await db.pruneIdempotentResponses();
      await db.authCleanup();
    }))
    .then(() => { void drainNotificationDeliveries().catch(() => console.error("Notification delivery journal unavailable")); })
    .catch((error) =>
      console.error("Maintenance generation failed", {
        code: error.code,
        message: error.message,
      }),
    )
    .finally(() => {
      maintenanceRunning = null;
    });
  return maintenanceRunning;
};
await performMaintenance();
const maintenanceTimer = setInterval(performMaintenance, 60_000);
maintenanceTimer.unref();
const performOperationalCycle=()=>backgroundJobs.run('observability',async()=>{const result=await operationalMonitor.cycle();if(result?.ok===false)throw Object.assign(new Error('Operational collection failed'),{code:safeTraceCode(result.code,'OPERATIONAL_STATE_UNAVAILABLE')});}).catch(error=>console.error('Operational job failed',{code:safeTraceCode(error.code,'JOB_EXECUTION_FAILED')}));
await performOperationalCycle();
const metricsServer = await startMetricsServer({ monitor: operationalMonitor, tokenFile: process.env.BYTRIX_METRICS_TOKEN_FILE });
const operationalTimer = setInterval(() => { void performOperationalCycle(); }, 60_000);
operationalTimer.unref();
server.listen(config.port, config.host, () => {
  console.log(
    `warehouse-api listening on ${process.env.API_TLS_CERT_FILE ? "https" : "http"}://${config.host}:${config.port}`,
  );
});
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, async () => {
    clearInterval(maintenanceTimer);
    clearInterval(operationalTimer);
    await metricsServer?.close();
    await realtime.close();
    server.close(async () => {
      await maintenanceRunning;
      await operationalMonitor.close();
      notificationPush.close();
      await db.close();
      process.exit(0);
    });
  });
