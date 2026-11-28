import { attachRealtime } from "./realtime/server.js";
import { createBusinessWorkflowRoutes } from "./routes/business-workflows.js";
import { createDocumentsRegistryRoutes } from "./routes/documents-registry.js";
import { retryExchange } from "./domain/exchange-worker.js";
import { createContextAccessRoutes } from "./routes/context-access.js";
import { createAccountingRoutes } from "./routes/accounting.js";
import { createMaintenanceImportRoutes } from "./routes/maintenance-import.js";
import fs from "node:fs";
import http from "node:http";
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
import { createPlatformRoutes } from "./routes/platform.js";
import { createPropertiesRoutes } from "./routes/properties.js";
import { createSystemRoutes } from "./routes/system.js";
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
import { createQueriesService } from "./services/queries.js";
import { createSpreadsheetService } from "./services/spreadsheet.js";
import { createStorageUtilsService } from "./services/storage-utils.js";

import { runMaintenance } from "./operations.js";

import { config } from "./config.js";
import { openDatabase } from "./persistence/database.js";
import { readCollectionsFor } from "./persistence/read-profiles.js";
import { PostgresTtlStore } from "./infrastructure/postgres-ttl-store.js";
import { bufferedResponse } from "./http/buffered-response.js";
import { preloadBody } from "./http/body.js";
import {
  authorizeIdempotentReplay,
  idempotencyFor,
  idempotencyKeyFor,
} from "./http/idempotency.js";
import { createFileStorage } from "./file-storage.js";
import { RedisTtlStore } from "./infrastructure/ttl-store.js";

const db = await openDatabase(config);
const importApprovalThreshold = Number.parseInt(
  process.env.IMPORT_APPROVAL_THRESHOLD ?? "25",
  10,
);
const storageDriver = createFileStorage(config);
const fileStorage = {
  ...storageDriver,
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
} = createNormalizersService({});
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
});
const {
  timeoutSignal,
  fetchJson,
  buildOtpMessage,
  buildPasswordResetMessage,
  hashResetCode,
  encodeEmailHeader,
  smtpRead,
  smtpCommand,
  createSmtpSocket,
  sendEmail,
  createMfaChallenge,
  consumeMfaChallenge,
  sendTelegramText,
  answerTelegramCallback,
  sendTelegramOtp,
  sendVkOtp,
  sendVkText,
  downloadUrlBuffer,
  extractTelegramMedia,
  downloadTelegramMedia,
  extractVkMedia,
  isCompletionText,
  sendWhatsAppOtp,
  deliverTenantOtp,
  deliverPasswordResetCode,
} = createDeliveryService({
  mfaChallengeStore,
  normalizeWhatsAppPhone,
  normalizePhoneKey,
  db,
  getMappedValue,
});
const {
  getNotificationRecipientUsers,
  getNotificationEmailForUser,
  dispatchNotification,
  notifyTicketEvent,
  notifyReadingEvent,
} = createNotificationsService({
  db,
  sendEmail,
  push: createPushService({
    config: readPushConfig(),
    listDevices: (userIds) => db.listPushDevices(userIds),
    deleteDevices: (tokens) => db.deletePushDevices(tokens),
  }),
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

const routes = [
  createSystemRoutes({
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
  }),
  createAuthRoutes({
    validateRequired,
    badRequest,
    db,
    unauthorized,
    ok,
    createMfaChallenge,
    sanitizeUser,
    consumeMfaChallenge,
    mfaChallengeStore,
    createOtpCode,
    deliverPasswordResetCode,
    serviceUnavailable,
    hashResetCode,
    normalizePhoneKey,
    notFound,
    deliverTenantOtp,
    otpStore,
    requireAuth,
    forbidden,
  }),
  createAgendaRoutes({ requirePortfolioWriteAccess, db, ok }),
  createContextAccessRoutes({ db, requireAuth, ok, json }),
  createBusinessWorkflowRoutes({
    db,
    requireAuth,
    ok,
    json,
    notifyTicketEvent,
    notifyReadingEvent,
  }),
  createDocumentsRegistryRoutes({
    db,
    requireAuth,
    ok,
    json,
    fileStorage,
    sanitizeFilename,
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
  }),
  createOperationsRoutes({ requireAuth, ok, db, created, notFound, json }),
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

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    const pathname = url.pathname;
    const method = request.method ?? "GET";

    if (method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, Idempotency-Key",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      });
      response.end();
      return;
    }

    if (pathname === "/health" && method === "GET") {
      await routes[0](request, response, url);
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
    const pending = bufferedResponse(response);
    const idempotencyKey = idempotencyKeyFor(request, method, url);
    await db.requestScope(
      {
        readOnly: method === "GET" || method === "HEAD",
        collections:
          method === "GET" || method === "HEAD"
            ? readCollectionsFor(pathname)
            : undefined,
        source: `${method} ${pathname}`,
      },
      async () => {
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
      code: error.code,
      message: error.message,
      constraint: error.constraint,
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
    json(response, error.status ?? (error instanceof SyntaxError ? 400 : 500), {
      error:
        error.status || error instanceof SyntaxError
          ? error.message
          : "Внутренняя ошибка сервера",
      code: error.code ?? (error.status ? "REQUEST_ERROR" : "INTERNAL_ERROR"),
      ...(error.fields ? { fields: error.fields } : {}),
    });
  }
});

const realtime = attachRealtime(server, {
  db,
  databaseUrl: config.databaseUrl,
  jwtSecret: config.jwtSecret,
});

let maintenanceRunning;
const performMaintenance = () => {
  if (maintenanceRunning) return maintenanceRunning;
  maintenanceRunning = db
    .requestScope({ readOnly: false }, async () => {
      runMaintenance(db);
      retryExchange(db, config.exchangeEnvironment);
      await db.pruneIdempotentResponses();
    })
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
server.listen(config.port, config.host, () => {
  console.log(
    `warehouse-api listening on http://${config.host}:${config.port}`,
  );
});
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, async () => {
    clearInterval(maintenanceTimer);
    await realtime.close();
    server.close(async () => {
      await maintenanceRunning;
      await db.close();
      process.exit(0);
    });
  });
