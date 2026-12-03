import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { z } from "zod";
import {
  requestContracts,
  agendaQuery,
} from "../packages/contracts/src/requests.ts";
import {
  pageQuery,
  exchangePageQuery,
  exchangeExportQuery,
} from "../packages/contracts/src/registry.ts";
import { tables } from "../apps/api/src/persistence/schema.js";
import { indexedSearchQuery } from "../packages/contracts/src/indexed-search.ts";
import { planGeometry } from "../packages/contracts/src/operations-platform.ts";
import {
  HTTP_API_VERSION,
  versionedApiPath,
} from "../packages/contracts/src/api-version.ts";
import { idempotencyKeyFor } from "../apps/api/src/http/idempotency.js";
import {
  expandRoute,
  projectRoot,
  readModelSchemas,
  routeHandler,
  scanHandlers,
  supplementaryOperations,
  canonicalSourceText,
  sourceSha256,
} from "./api-inventory.mjs";

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
});
const items = (name) => object({ items: { type: "array", items: ref(name) } });
const string = { type: "string" };
const responseTraceHeaders = {
  "X-Request-ID": { $ref: "#/components/headers/RequestId" },
  "X-Trace-ID": { $ref: "#/components/headers/TraceId" },
  "API-Version": { $ref: "#/components/headers/ApiVersion" },
};
const authenticationResult = {
  oneOf: [ref("WebAuthenticationResult"), ref("NativeAuthenticationResult")],
};
const knownResponses = {
  "GET /api/auth/csrf": object({
    csrfToken: string,
    sessionId: string,
    userId: string,
  }),
  "POST /api/auth/refresh": authenticationResult,
  "POST /api/auth/tenant/verify-otp": authenticationResult,
  "POST /api/auth/tenant/password-login": {
    oneOf: [
      ref("WebAuthenticationResult"),
      ref("NativeAuthenticationResult"),
      ref("TenantPasswordMfaChallenge"),
    ],
  },
  "POST /api/auth/tenant/verify-password-2fa": authenticationResult,
  "POST /api/auth/staff/verify-2fa": authenticationResult,
  "POST /api/auth/staff/enroll-2fa": authenticationResult,
  "POST /api/auth/staff/login": {
    oneOf: [
      ref("WebAuthenticationResult"),
      ref("NativeAuthenticationResult"),
      ref("MfaChallenge"),
      ref("MfaEnrollmentChallenge"),
    ],
  },
  "GET /api/auth/me": object({ user: ref("SessionUser"), sessionId: string }),
  "GET /api/auth/sessions": items("AuthSessionView"),
  "GET /api/integrations/bot-links": ref("BotLinksStatus"),
  "GET /api/background-jobs": object({
    items: { type: "array", items: ref("BackgroundJob") },
    history: { type: "array", items: ref("BackgroundJobRun") },
  }),
  "GET /api/search": ref("IndexedSearchResult"),
  "GET /api/auth/tenant/onboarding": ref("TenantOnboarding"),
  "GET /api/system/readiness": ref("SystemReadiness"),
  "GET /api/dashboard/overview": ref("Overview"),
  "GET /api/notifications": items("NotificationItem"),
  "GET /api/floorplans/{id}": object({ item: ref("FloorplanPreview") }),
  "GET /api/floorplans/{id}/full": object({ item: ref("FloorPlan") }),
  "GET /api/floorplans": items("FloorplanPreview"),
  "GET /api/handovers/candidates": object({ items: { type: "array", items: object({ id: string, name: string, participant: { type: "boolean" }, responsible: { type: "boolean" } }) } }),
  "GET /api/properties": items("Property"),
  "GET /api/units": items("Unit"),
  "GET /api/tenants": items("Tenant"),
  "GET /api/tenants/{id}/detail": ref("TenantDetail"),
  "GET /api/leases": items("Lease"),
  "GET /api/leases/{id}/documents": items("LeaseDocument"),
  "GET /api/tickets": items("Ticket"),
  "GET /api/tickets/{id}": object({ item: ref("Ticket") }),
  "GET /api/tickets/{id}/comments": items("TicketComment"),
  "GET /api/chat/comments": items("TicketComment"),
  "GET /api/tickets/{id}/attachments": items("TicketAttachment"),
  "GET /api/tickets/{id}/history": items("TicketHistoryEvent"),
  "GET /api/billing/invoices": items("BillingInvoice"),
  "GET /api/billing/reconciliation": ref("BillingReconciliation"),
  "GET /api/checklist-templates": items("ChecklistTemplate"),
  "GET /api/import-approvals": items("ImportApproval"),
  "GET /api/import-batches": items("ImportBatch"),
};
const contentTypeFor = (route) => {
  const [, p] = route.split(" ");
  if (/\/thumbnail\.svg$/.test(p)) return "image/svg+xml";
  if (/\/export\.ics$/.test(p)) return "text/calendar";
  if (/\/(export|closing-pack)$|\.xlsx$|maintenance-import\/template$/.test(p))
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (/\/document$/.test(p)) return "text/html";
  if (/\/templates\/\{id\}\/pdf$/.test(p)) return "application/pdf";
  if (/\/templates\/\{id\}\/docx$/.test(p))
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (
    /^GET \/api\/(exports\/|import-templates\/)|^GET .*\/(attachments|documents)\/\{id2\}$|^GET \/api\/documents\/(access\/\{token\}|\{id\}\/file)$|audit-export$/.test(
      route,
    )
  )
    return "*/*";
  return "application/json";
};
const contractSchema = (schema) => {
  const json = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
  });
  delete json.$schema;
  return {
    ...json,
    "x-runtime-validation":
      "Actual strict Zod input DTO. Cross-field refinements, transforms, authorization and domain checks also execute on the server and are not fully expressible in JSON Schema.",
  };
};
const publicAuth = new Set([
  "/api/auth/staff/login",
  "/api/auth/staff/verify-2fa",
  "/api/auth/staff/enroll-2fa",
  "/api/auth/password-reset/request",
  "/api/auth/password-reset/confirm",
  "/api/auth/tenant/request-otp",
  "/api/auth/tenant/verify-otp",
  "/api/auth/tenant/password-login",
  "/api/auth/tenant/verify-password-2fa",
]);
function securityFor(template, kind) {
  if (kind === "public" || publicAuth.has(template)) return [];
  if (kind === "signed") return [];
  if (kind === "telegram") return [{ TelegramWebhookSecret: [] }];
  if (kind === "vk") return []; // The provider's secret is validated in its JSON envelope.
  if (kind === "source" || template.startsWith("/api/integrations/accounting/"))
    return [{ AccountingSourceBearer: [] }];
  if (template === "/api/auth/csrf") return [{ RefreshCookie: [] }];
  if (kind === "refresh" || template === "/api/auth/refresh")
    return [{ RefreshCookie: [], CsrfHeader: [] }, {}];
  if (template === "/api/auth/logout")
    return [
      { UserAccessBearer: [] },
      { RefreshCookie: [], CsrfHeader: [] },
      {},
    ];
  return [{ UserAccessBearer: [] }];
}
function idempotent(method, sample) {
  return Boolean(
    idempotencyKeyFor(
      { headers: { "idempotency-key": "documentation-fixture-key" } },
      method,
      new URL(sample, "https://example.invalid"),
    ),
  );
}
export function generateOpenApi(root = projectRoot) {
  const handlers = scanHandlers(root),
    schemas = readModelSchemas(root),
    operations = new Map();
  const authFields = {
    token: string,
    sessionId: string,
    userId: string,
    expiresAt: { type: "string", format: "date-time" },
    user: ref("SessionUser"),
  };
  schemas.PlanGeometry = {
    ...z.toJSONSchema(planGeometry, { target: "draft-2020-12", io: "output" }),
    "x-type-source": "packages/contracts/src/operations-platform.ts",
    description: "Visible geometric elements of the floor plan.",
  };
  schemas.WebAuthenticationResult = {
    ...object({ ...authFields, csrfToken: string }),
    not: { required: ["refreshToken"] },
    "x-projection-source":
      "apps/api/src/services/auth-sessions.js: finishAuthentication(web), not a runtime response validator",
  };
  schemas.NativeAuthenticationResult = {
    ...object({ ...authFields, refreshToken: string }),
    not: { required: ["csrfToken"] },
    "x-projection-source":
      "apps/api/src/services/auth-sessions.js: finishAuthentication(native), not a runtime response validator",
  };
  schemas.MfaChallenge = object({
    mfaRequired: { const: true },
    mfaToken: { type: "string", format: "uuid" },
    user: object({
      email: { anyOf: [string, { type: "null" }] },
      fullName: string,
    }),
  });
  schemas.TenantPasswordMfaChallenge = object({
    mfaRequired: { const: true },
    mfaToken: { type: "string", format: "uuid" },
  });
  schemas.MfaEnrollmentChallenge = object({
    mfaSetupRequired: { const: true },
    enrollmentToken: { type: "string", format: "uuid" },
    secret: string,
    otpauthUrl: string,
    user: object({
      email: { anyOf: [string, { type: "null" }] },
      fullName: string,
    }),
  });
  const register = (method, route, { contract, file, security } = {}) => {
    const key = `${method} ${route.template}`;
    if (operations.has(key)) throw Error(`DUPLICATE_OPERATION:${key}`);
    const match = routeHandler(handlers, route.sample, file),
      schemaName = `Input_${method}_${route.template.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")}`,
      media = contentTypeFor(key);
    const operation = {
      operationId: key.replace(/[^a-zA-Z0-9]+/g, "_").replace(/_$/g, ""),
      summary: key,
      tags: [match.handler.file.split("/").at(-1).replace(/\.js$/, "")],
      security: securityFor(route.template, security),
      parameters: route.parameters.map((p) => ({
        in: "path",
        name: p.name,
        required: true,
        schema: { type: "string", pattern: p.pattern },
      })),
      responses: {
        [knownResponses[key] || method === "GET" ? "200" : "2XX"]: {
          description:
            "Successful response. Entity/context permissions and current session are rechecked at runtime. Creation handlers can return 201; other commands return 200.",
          content: {
            [media]: {
              schema:
                media === "application/json"
                  ? (knownResponses[key] ?? {})
                  : { type: "string", format: "binary" },
            },
          },
        },
        400: { $ref: "#/components/responses/BadRequest" },
        401: { $ref: "#/components/responses/Unauthorized" },
        403: { $ref: "#/components/responses/Forbidden" },
        404: { $ref: "#/components/responses/NotFound" },
        409: { $ref: "#/components/responses/Conflict" },
        429: { $ref: "#/components/responses/RateLimited" },
        500: { $ref: "#/components/responses/ServerError" },
      },
      "x-handler": {
        file: match.handler.file,
        sha256: match.handler.sha256,
        evidence: match.evidence,
      },
      "x-authorization":
        "Live session plus current role ceiling, explicit permissions and record/context ACL. The handler's permission vocabulary is informational, not a list that all callers must satisfy simultaneously.",
      "x-handler-permission-vocabulary": match.handler.permissions,
      "x-response-schema-status": knownResponses[key]
        ? "static TypeScript projection; response runtime validator not installed"
        : media === "application/json"
          ? "open: handler response has no centrally registered runtime schema"
          : "binary download; actual content type comes from the file/template",
    };
    if (contract) {
      schemas[schemaName] = contractSchema(contract.schema);
      operation.requestBody = {
        required: true,
        content: { "application/json": { schema: ref(schemaName) } },
      };
      operation["x-request-contract"] = {
        method: contract.method,
        pattern: contract.path.source,
      };
      operation.responses["413"] = { $ref: "#/components/responses/TooLarge" };
      operation.responses["415"] = {
        $ref: "#/components/responses/UnsupportedMedia",
      };
    } else if (["telegram", "vk"].includes(security)) {
      operation.requestBody = {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              additionalProperties: true,
              description:
                "Provider-owned webhook envelope; not an application strict DTO.",
            },
          },
        },
      };
      operation["x-request-schema-status"] = "provider-owned";
    } else
      operation["x-request-schema-status"] =
        "no centrally registered JSON body DTO; bodyless route";
    if (idempotent(method, route.sample))
      operation.parameters.push({
        in: "header",
        name: "Idempotency-Key",
        required: false,
        schema: { type: "string", pattern: "^[A-Za-z0-9_-]{16,128}$" },
        description:
          "Only this route participates in stored command receipts. The same authenticated user and identical method/path/query/raw body are required; cached responses recheck current ACL. Original key/body must be retained on ambiguous retry.",
      });
    if (security === "signed") {
      operation.description =
        "Five-minute maximum signed document URL. No access JWT in the URL. Signature binds user, active auth session, document ID and exact version; current document ACL and version are rechecked on GET. Revoke the session or change access/version to invalidate the link.";
      operation["x-signed-document-capability"] = {
        maxTtlSeconds: 300,
        currentSessionRequired: true,
        currentAclRequired: true,
      };
      Object.assign(
        operation.parameters.find((p) => p.name === "token").schema,
        {
          maxLength: 2000,
          pattern: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$",
        },
      );
    }
    if (security === "vk")
      operation.description =
        "Provider callback validates secret and exact group_id in JSON; no user access JWT is accepted in their place. Response is provider-defined text (confirmation or ok).";
    if (["telegram", "vk"].includes(security))
      operation.responses["2XX"].content = { "*/*": { schema: {} } };
    if (route.template === "/api/auth/refresh")
      operation.description =
        "Web: HttpOnly SameSite=Strict refresh cookie plus Origin and X-CSRF-Token. Native: refreshToken in JSON, saved only in OS secure storage. rotationId is mandatory and must survive an ambiguous retry; it rotates the token pair once. The empty security alternative represents this body-carried grant, not anonymous refresh.";
    if (route.template === "/api/auth/csrf")
      operation.description =
        "Read current session's CSRF token using the HttpOnly web refresh cookie; this bootstrap GET does not itself require a CSRF header. A supplied Origin must be trusted; same-origin GET may omit Origin. Does not issue an access or refresh token.";
    if (route.template === "/api/auth/logout")
      operation.description =
        "Revoke current session using access JWT or a valid refresh grant. Web cookie path requires trusted Origin/CSRF. Body-grant alternative is for native refresh credentials, never anonymous logout of another account.";
    if (route.template.endsWith("/comments"))
      operation.description =
        "Internal and client audiences are distinct. Staff default internal, tenant default client; tenants cannot create or read internal comments. Current ACL also applies to list, count, notification and idempotent replay.";
    if (key === "POST /api/diagnostics" || method === "HEAD") {
      delete operation.responses["2XX"];
      delete operation.responses["200"];
      operation.responses[key === "POST /api/diagnostics" ? "204" : "200"] = {
        description:
          key === "POST /api/diagnostics"
            ? "Accepted coded diagnostic metadata; no response body."
            : "Headers for the generated specification; no response body.",
      };
      operation["x-response-schema-status"] =
        "empty: handler returns no response body";
    }
    operations.set(key, { method, route, operation });
  };
  for (const contract of requestContracts)
    for (const route of expandRoute(contract.path))
      register(contract.method, route, { contract });
  for (const [file, method, template, security] of supplementaryOperations) {
    const parameters = [...template.matchAll(/\{([^}]+)\}/g)].map(
      ([, name]) => ({
        name,
        pattern: name === "token" ? "^[A-Za-z0-9_.-]+$" : "^[a-zA-Z0-9-]+$",
      }),
    );
    register(
      method,
      {
        template,
        sample: template.replace(/\{[^}]+\}/g, "fixture-id"),
        parameters,
      },
      { file, security },
    );
  }
  for (const p of ["/api/agenda", "/api/agenda/export.ics"])
    addQuery(operations.get(`GET ${p}`).operation, contractSchema(agendaQuery));
  addQuery(
    operations.get("GET /api/search").operation,
    contractSchema(indexedSearchQuery),
  );
  operations.get("GET /api/background-jobs").operation.parameters.push({
    in: "query",
    name: "name",
    required: false,
    schema: {
      type: "string",
      enum: ["maintenance", "notification_delivery", "observability"],
    },
    description:
      "Optional validated job name; includes its persisted run history. This handler ignores other query keys.",
  });
  for (const p of ["/api/announcements/options", "/api/equipment-hierarchy"])
    operations.get(`GET ${p}`).operation.parameters.push({
      in: "query",
      name: "propertyId",
      required: false,
      schema: string,
      description:
        "Optional property selection; current role/context access remains authoritative.",
    });
  for (const [path, name, required] of [
    ["/api/floorplans", "propertyId", true], ["/api/floorplans", "buildingId", false],
    ["/api/floorplans", "unitId", false],
    ["/api/handovers/candidates", "unitId", true], ["/api/handovers/candidates", "leaseId", true],
  ]) operations.get(`GET ${path}`).operation.parameters.push({ in: "query", name, required, schema: string });
  operations.get("GET /api/operations").operation.parameters.push({ in: "query", name: "floorplans", required: false, schema: { type: "string", enum: ["omit"] } });
  operations.get("GET /api/chat/comments").operation.parameters.push({ in: "query", name: "tenantId", required: true, schema: string });
  operations.get("GET /api/accounting/operations").operation.parameters.push({
    in: "query",
    name: "sourceId",
    required: false,
    schema: string,
    description:
      "Optional source selection; requires administrator and accounting.manage.",
  });
  operations.get("GET /api/accounting/reports/{id}").operation.parameters.push(
    {
      in: "query",
      name: "offset",
      required: false,
      schema: { type: "integer", minimum: 0, default: 0 },
    },
    {
      in: "query",
      name: "limit",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: 200, default: 100 },
    },
  );
  addQuery(
    operations.get("GET /api/accounting/exchange").operation,
    contractSchema(exchangePageQuery),
  );
  addQuery(
    operations.get("GET /api/accounting/exchange.xlsx").operation,
    contractSchema(exchangeExportQuery),
  );
  addQuery(
    operations.get("GET /api/audit").operation,
    contractSchema(
      pageQuery.extend({ entityId: z.string().max(100).optional() }),
    ),
  );
  const paths = {};
  for (const [, { method, route, operation }] of [...operations].sort(
    ([a], [b]) => a.localeCompare(b, "en"),
  )) {
    operation.parameters.push({
      in: "header",
      name: "X-Trace-ID",
      required: false,
      schema: { type: "string", pattern: "^(?!0{32}$)[a-f0-9]{32}$" },
      description:
        "Optional non-secret correlation for a logical operation. Invalid values are replaced; this is never an authentication credential. The server always creates a separate immutable X-Request-ID for each HTTP attempt.",
    });
    for (const response of Object.values(operation.responses))
      if (!response.$ref)
        response.headers = structuredClone(responseTraceHeaders);
    operation["x-api-entry"] = "legacy";
    paths[route.template] ??= {};
    paths[route.template][method.toLowerCase()] = operation;
    if (route.template.startsWith("/api/")) {
      const alias = versionedApiPath(route.template),
        versioned = structuredClone(operation);
      versioned.operationId = "V1_" + operation.operationId;
      versioned.summary = `${method} ${alias}`;
      versioned["x-api-entry"] = "v1";
      versioned["x-canonical-path"] = route.template;
      versioned["x-alias-source"] =
        "apps/api/src/http/request-trace.js: canonicalizeApiUrl before DTO/auth/idempotency";
      paths[alias] ??= {};
      paths[alias][method.toLowerCase()] = versioned;
    }
  }
  const sourceFiles = handlers.map(({ file, sha256 }) => ({ file, sha256 }));
  for (const name of fs
    .readdirSync(path.join(root, "packages/contracts/src"))
    .filter((n) => /\.(ts|js)$/.test(n))
    .sort()) {
    const file = `packages/contracts/src/${name}`;
    sourceFiles.push({
      file,
      sha256: sourceSha256(fs.readFileSync(path.join(root, file))),
    });
  }
  for (const file of [
    "apps/api/src/http/body.js",
    "apps/api/src/http/request-trace.js",
    "apps/api/src/http/idempotency.js",
    "apps/api/src/services/auth-transport.js",
    "apps/api/src/services/document-access.js",
    "apps/api/src/services/bots/telegram.js",
    "apps/api/src/services/bots/vk.js",
    "apps/api/src/realtime/server.js",
  ])
    sourceFiles.push({
      file,
      sha256: sourceSha256(fs.readFileSync(path.join(root, file))),
    });
  const representedSamples = [...operations.values()].map(
      ({ route }) => route.sample,
    ),
    unrepresentedLiteralPaths = handlers.flatMap((h) =>
      h.literals
        .filter(
          (p) =>
            !p.endsWith("/") &&
            !representedSamples.includes(p) &&
            !p.includes("?"),
        )
        .map((p) => ({ file: h.file, path: p })),
    );
  const exactHandlerOperations = handlers.flatMap((h) =>
      h.exactOperations.map((o) => ({ ...o, file: h.file })),
    ),
    missingExactOperations = exactHandlerOperations.filter(
      (o) => !operations.has(`${o.method} ${o.path}`),
    );
  if (missingExactOperations.length)
    throw Error(
      `HANDLER_OPERATION_NOT_DOCUMENTED:${JSON.stringify(missingExactOperations)}`,
    );
  return {
    openapi: "3.1.1",
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    info: {
      title: "Склад Контур — HTTP API",
      version: "v" + HTTP_API_VERSION,
      description:
        "Generated from current route handlers, actual strict Zod input DTOs and TypeScript response projections. Versioned /api/v1 routes and preserved /api compatibility aliases share the same validation, authorization and command receipts. Unsupported versions fail closed. Open response schemas deliberately mean unspecified shape, not a closed contract. Business validation and ACL remain authoritative.",
    },
    servers: [
      {
        url: "/",
        description:
          "Same-origin API deployment; no private host or environment configuration is embedded.",
      },
    ],
    security: [{ UserAccessBearer: [] }],
    paths,
    components: {
      headers: {
        RequestId: {
          description:
            "Server-generated immutable identity of this HTTP attempt; supplied X-Request-ID is not trusted.",
          schema: { type: "string", format: "uuid" },
        },
        TraceId: {
          description:
            "Non-secret logical-operation correlation. Validated X-Trace-ID is retained; otherwise generated by server. Does not grant access.",
          schema: { type: "string", pattern: "^(?!0{32}$)[a-f0-9]{32}$" },
        },
        ApiVersion: {
          description:
            "HTTP contract version served by this handler, including legacy aliases.",
          schema: { const: HTTP_API_VERSION },
        },
      },
      securitySchemes: {
        UserAccessBearer: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "15-minute access JWT with type=access, aud=warehouse-api, sub and sid. Server verifies active session/account, current role/permissions and context ACL. Refresh credentials never authorize ordinary business endpoints.",
        },
        AccountingSourceBearer: {
          type: "http",
          scheme: "bearer",
          description:
            "Opaque accounting-source token, distinct from user JWT. Bound to exact source ID and test/production exchange environment; source permissions do not grant user access.",
        },
        RefreshCookie: {
          type: "apiKey",
          in: "cookie",
          name: "__Host-warehouse_refresh",
          description:
            "Production HttpOnly; Secure; SameSite=Strict; Path=/. Development uses warehouse_refresh. Only auth lifecycle endpoints consume this cookie.",
        },
        CsrfHeader: {
          type: "apiKey",
          in: "header",
          name: "X-CSRF-Token",
          description:
            "Session-bound CSRF token for cookie-authenticated refresh/revoke; trusted Origin also required.",
        },
        TelegramWebhookSecret: {
          type: "apiKey",
          in: "header",
          name: "X-Telegram-Bot-Api-Secret-Token",
          description:
            "Provider callback secret configured outside this specification.",
        },
      },
      schemas: {
        ApiError: object(
          {
            error: string,
            code: string,
            requestId: { type: "string", format: "uuid" },
            traceId: { type: "string", pattern: "^(?!0{32}$)[a-f0-9]{32}$" },
            fields: {
              description:
                "Validation details; shape depends on DTO/domain error.",
            },
          },
          ["error"],
        ),
        ...Object.fromEntries(
          Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b, "en")),
        ),
      },
      responses: Object.fromEntries(
        Object.entries({
          BadRequest: "Invalid JSON/DTO or business rule",
          Unauthorized: "Authentication or active session required",
          Forbidden: "Current permission/context access denied",
          NotFound: "Route or permitted record not found",
          Conflict: "Stale version, duplicate or conflicting business state",
          RateLimited: "Rate limit reached",
          ServerError: "Server error",
          TooLarge: "Request body exceeds route-specific limit",
          UnsupportedMedia: "Expected Content-Type: application/json",
        }).map(([key, description]) => [
          key,
          {
            description,
            headers: structuredClone(responseTraceHeaders),
            content: { "application/json": { schema: ref("ApiError") } },
          },
        ]),
      ),
    },
    "x-inventory": {
      requestContractPatterns: requestContracts.length,
      operations: Object.values(paths).reduce(
        (count, methods) => count + Object.keys(methods).length,
        0,
      ),
      canonicalOperations: operations.size,
      compatibilityAliases: [...operations.values()].filter(({ route }) =>
        route.template.startsWith("/api/"),
      ).length,
      paths: Object.keys(paths).length,
      responseTypeSchemas: Object.keys(readModelSchemas(root)).length,
      handlerFiles: handlers.length,
      exactHandlerOperations,
      sourceFiles,
      sourceHashFormat:
        "SHA-256 of UTF-8 source text normalized to LF; runtime migration checksums are independent",
      unrepresentedLiteralPaths,
      extraction:
        "Strict input regexes expanded; bodyless/read/download endpoints reviewed against handler AST literals/anchored match expressions. Handler matching proves path presence; it is not a replacement for runtime HTTP tests.",
    },
    "x-version-policy": {
      current: HTTP_API_VERSION,
      canonicalPrefix: "/api/v1",
      compatibilityPrefix: "/api",
      legacyRemovalDate: null,
      incompatibleChangesRequireNewVersion: true,
      unsupportedVersionStatus: 404,
      unsupportedVersionCode: "API_VERSION_UNSUPPORTED",
      mobileReleaseCompatibility:
        "Separate matched-client acceptance is required; aliases do not prove previous-APK or time-window compatibility.",
    },
    "x-realtime": {
      path: "/api/realtime",
      versionedPath: "/api/v1/realtime",
      query:
        "Only zero or one trace_id parameter is allowed; its value must be non-zero 32 lowercase hexadecimal characters. Access/refresh tokens and all other query parameters are rejected.",
      correlation:
        "Upgrade response includes immutable X-Request-ID and X-Trace-ID. Frame protocol remains version 1 with unchanged payload fields.",
      transport: "WebSocket upgrade; not a regular REST operation",
      source: "apps/api/src/realtime/server.js",
      authentication:
        "First protocol message carries short-lived access token; active session, trusted origin and allowed resource topics are checked.",
    },
    externalDocs: {
      url: "https://spec.openapis.org/oas/v3.1.1.html",
      description:
        "OpenAPI 3.1.1 / JSON Schema 2020-12. DTO converter: https://zod.dev/json-schema",
    },
  };
}
function addQuery(operation, schema) {
  for (const [name, definition] of Object.entries(schema.properties))
    operation.parameters.push({
      in: "query",
      name,
      required: schema.required?.includes(name) ?? false,
      schema: definition,
    });
}

// SQL-only repositories intentionally stay outside the business snapshot.
// Replay the registered CREATE/ALTER DDL vocabulary for their real columns and
// composite FKs; use the source table registry for business projections.
export function registeredMigrations(root = projectRoot) {
  const file = fs.readFileSync(
      path.join(root, "apps/api/src/persistence/migrate.js"),
      "utf8",
    ),
    ast = ts.createSourceFile("migrate.js", file, ts.ScriptTarget.Latest, true);
  let names;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(ast) === "migrations" &&
      ts.isArrayLiteralExpression(node.initializer)
    )
      names = node.initializer.elements.map((n) => {
        if (!ts.isStringLiteral(n)) throw Error("DYNAMIC_MIGRATION_REGISTRY");
        return n.text;
      });
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (!names?.length) throw Error("MIGRATION_REGISTRY_NOT_FOUND");
  return names.map((name) => ({
    name,
    sql: canonicalSourceText(
      fs.readFileSync(
        path.join(root, "apps/api/src/persistence/migrations", name),
        "utf8",
      ),
    ),
  }));
}
function balancedEnd(text, start) {
  let depth = 0,
    quote = "";
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) {
        if (text[i + 1] === quote) i++;
        else quote = "";
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "(") depth++;
    if (c === ")" && --depth === 0) return i;
  }
  throw Error("UNBALANCED_SQL");
}
function splitSql(text) {
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") i = balancedEnd(text, i);
    else if (text[i] === "'" || text[i] === '"') {
      const q = text[i++];
      while (i < text.length && (text[i] !== q || text[i + 1] === q)) {
        if (text[i] === q) i++;
        i++;
      }
    } else if (text[i] === ",") {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...out, text.slice(start).trim()];
}
export function relationalInventory(root = projectRoot) {
  const migrations = registeredMigrations(root),
    definitions = new Map(),
    foreignKeys = [];
  const unquote = (s) => s.trim().replaceAll('"', ""),
    names = (s) => s.split(",").map(unquote);
  function tableForeignKey(table, definition) {
    const match = definition.match(/^(?:CONSTRAINT\s+"?\w+"?\s+)?FOREIGN KEY\s*\(([^)]+)\)\s+REFERENCES warehouse\."?(\w+)"?\s*\(([^)]+)\)/i);
    if (!match) return false;
    foreignKeys.push({ from: table.name, columns: names(match[1]), to: match[2], targetColumns: names(match[3]) });
    return true;
  }
  function column(table, definition) {
    const match = definition.match(
      /^"?(\w+)"?\s+(text|numeric(?:\([^)]*\))?|integer|bigint|bigserial|serial|boolean|timestamptz|timestamp|date|uuid|jsonb)\b/i,
    );
    if (!match) return;
    const [, name, type] = match,
      row = {
        name,
        sql: name,
        type:
          { bigserial: "bigint", serial: "integer" }[type.toLowerCase()] ??
          type.toLowerCase(),
        required:
          /\bNOT NULL\b|\bPRIMARY KEY\b|\bGENERATED (?:ALWAYS|BY DEFAULT) AS IDENTITY\b/i.test(
            definition,
          ) || /^(bigserial|serial)$/i.test(type),
      };
    table.columns.set(name, row);
    if (/\bPRIMARY KEY\b/i.test(definition)) table.key = [name];
    const reference = definition.match(
      /\bREFERENCES\s+warehouse\."?(\w+)"?\s*\(([^)]+)\)/i,
    );
    if (reference)
      foreignKeys.push({
        from: table.name,
        columns: [name],
        to: reference[1],
        targetColumns: names(reference[2]),
      });
  }
  const migrationSql = [
    ...migrations,
    {
      name: "runtime-migration-control",
      sql: "CREATE TABLE warehouse.schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL)",
    },
  ];
  for (const { name: migration, sql: original } of migrationSql) {
    const sql = original.replace(/--[^\r\n]*/g, "");
    const create =
      /CREATE TABLE(?: IF NOT EXISTS)? warehouse\."?(\w+)"?\s*\(/gi;
    for (const m of sql.matchAll(create)) {
      const start = m.index + m[0].length - 1,
        body = sql.slice(start + 1, balancedEnd(sql, start)),
        table = {
          name: m[1],
          columns: new Map(),
          key: [],
          createdIn: migration,
        };
      for (const entry of splitSql(body)) {
        const pk = entry.match(/^PRIMARY KEY\s*\(([^)]+)\)/i);
        if (pk) table.key = names(pk[1]);
        else if (!tableForeignKey(table, entry)) column(table, entry);
      }
      definitions.set(table.name, table);
    }
    const alter = /ALTER TABLE warehouse\."?(\w+)"?\s+([^;]+);/gi;
    for (const m of sql.matchAll(alter)) {
      const table = definitions.get(m[1]);
      if (!table) continue;
      for (const action of splitSql(m[2])) {
        const add = action.match(/^ADD(?: COLUMN)?\s+(.+)$/is);
        if (add && !/^(CONSTRAINT|FOREIGN|UNIQUE|CHECK)\b/i.test(add[1]))
          column(table, add[1]);
        const drop = action.match(/^DROP COLUMN(?: IF EXISTS)?\s+"?(\w+)"?/i);
        if (drop) table.columns.delete(drop[1]);
        const nullable = action.match(
          /^ALTER COLUMN\s+"?(\w+)"?\s+(SET|DROP) NOT NULL/i,
        );
        if (nullable && table.columns.has(nullable[1]))
          table.columns.get(nullable[1]).required =
            nullable[2].toUpperCase() === "SET";
        const fk = action.match(
          /FOREIGN KEY\s*\(([^)]+)\)\s+REFERENCES warehouse\."?(\w+)"?\s*\(([^)]+)\)/i,
        );
        if (fk)
          foreignKeys.push({
            from: table.name,
            columns: names(fk[1]),
            to: fk[2],
            targetColumns: names(fk[3]),
          });
      }
    }
  }
  // Migration001 adds initial FKs after all tables exist.
  // They are already collected by the ALTER replay; de-duplicate identical
  // declarations while retaining composite ownership constraints separately.
  const unique = new Map(foreignKeys.map((fk) => [JSON.stringify(fk), fk]));
  for (const [name, table] of Object.entries(tables)) {
    if (!definitions.has(name))
      throw Error(`REGISTERED_BUSINESS_TABLE_NOT_MIGRATED:${name}`);
    const sql = definitions.get(name);
    for (const c of table.columns)
      if (!sql.columns.has(c.sql))
        throw Error(`BUSINESS_COLUMN_NOT_MIGRATED:${name}.${c.sql}`);
  }
  for (const fk of unique.values()) {
    const source = definitions.get(fk.from),
      target = definitions.get(fk.to);
    if (
      !source ||
      !target ||
      fk.columns.some((c) => !source.columns.has(c)) ||
      fk.targetColumns.some((c) => !target.columns.has(c))
    )
      throw Error(`INVALID_SCHEMA_REFERENCE:${JSON.stringify(fk)}`);
  }
  return {
    tables: [...definitions.values()]
      .map((t) => ({
        ...t,
        columns: [...t.columns.values()].map((c) => ({
          ...c,
          required: c.required || t.key.includes(c.name),
        })),
        businessSnapshot: Boolean(tables[t.name]),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "en")),
    foreignKeys: [...unique.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b), "en"),
    ),
    migrations: migrations.map(({ name, sql }) => ({
      name,
      sha256: sourceSha256(sql),
    })),
  };
}
export function generateErd(root = projectRoot) {
  const inventory = relationalInventory(root),
    groups = {
      "Объекты и аренда": [],
      "Заявки и эксплуатация": [],
      "Учёт, показания и обмен": [],
      "Доступ, уведомления и служебные данные": [],
    };
  const groupFor = (name) =>
    /^(properties|buildings|entrances|floors|floor_plans|units|tenants|leases|lease_|tenant_|billing_|meter_readings)/.test(
      name,
    )
      ? "Объекты и аренда"
      : /^(tickets|ticket_|maintenance_|equipment|service_|materials|contractors|estimates|dispatch_|announcements|operating_)/.test(
            name,
          )
        ? "Заявки и эксплуатация"
        : /^(account|personal_|external_|exchange_|meters|resource_|reading_)/.test(
              name,
            )
          ? "Учёт, показания и обмен"
          : "Доступ, уведомления и служебные данные";
  for (const table of inventory.tables)
    groups[groupFor(table.name)].push(table);
  const sections = Object.entries(groups).map(([name, members]) => {
    const memberNames = new Set(members.map((t) => t.name)),
      fks = inventory.foreignKeys.filter((fk) => memberNames.has(fk.from)),
      related = new Set(fks.map((fk) => fk.to));
    const declarations = [
      ...members,
      ...inventory.tables
        .filter((t) => related.has(t.name) && !memberNames.has(t.name))
        .map((t) => ({
          ...t,
          columns: t.columns.filter((c) => t.key.includes(c.name)),
        })),
    ];
    const diagram = declarations
      .map(
        (t) =>
          `  ${t.name} {\n${t.columns
            .map((c) => {
              const labels = [
                t.key.includes(c.name) ? "PK" : "",
                fks.some(
                  (fk) => fk.from === t.name && fk.columns.includes(c.name),
                )
                  ? "FK"
                  : "",
              ]
                .filter(Boolean)
                .join(",");
              return `    ${c.type.replace(/[^a-zA-Z0-9_]/g, "_")} ${c.name}${labels ? ` ${labels}` : ""}`;
            })
            .join("\n")}\n  }`,
      )
      .join("\n");
    const relations = fks
      .map((fk) => {
        const row = inventory.tables.find((t) => t.name === fk.from),
          mandatory = fk.columns.every(
            (c) => row.columns.find((x) => x.name === c)?.required,
          );
        return `  ${fk.to} ${mandatory ? "||" : "|o"}--o{ ${fk.from} : "${fk.columns.join(" + ")}"`;
      })
      .join("\n");
    return `## ${name}\n\nВнешние сущности показаны только ключами; полный список полей находится в своём разделе.\n\n\`\`\`mermaid\nerDiagram\n${diagram}\n${relations}\n\`\`\``;
  });
  return `# Реляционная схема Склад Контур\n\nСгенерировано \`node scripts/generate-openapi.mjs\` из **зарегистрированных** SQL-миграций и текущего отображения бизнес-таблиц. Это схема исходников данного выпуска, а не утверждение о применённых миграциях production. Данные, контакты, хеши паролей и значения секретов не читаются.\n\n${inventory.tables.length} таблиц; ${Object.keys(tables).length} входят в бизнес-проекцию; ${inventory.foreignKeys.length} внешних ключей; ${inventory.migrations.length} зарегистрированных миграций. Составные FK сохранены отдельными связями. Полиморфные \`entity_type/entity_id\`, \`external_links.local_id\` и JSONB не изображаются как физические FK: их целостность проверяется доменной логикой. Индексы, CHECK, exclusion constraints и триггеры остаются в SQL, диаграммы их не заменяют.\n\nSQL-only таблицы сессий, refresh-хешей, устройств push и командных квитанций не входят в общий business snapshot. Приватные authentication receipts содержат ciphertext; refresh-токены — только хеши.\n\n${sections.join("\n\n")}\n\n## Источники\n\n| Миграция | SHA-256 |\n|---|---|\n${inventory.migrations.map((m) => `| ${m.name} | ${m.sha256} |`).join("\n")}\n\nТекущие типы бизнес-колонок: \`apps/api/src/persistence/schema.js\` и \`business-schema.js\`. Физические SQL-only колонки и связи: зарегистрированные файлы из \`migrate.js\`. Артефакт полного машинного описания: [database-schema.json](api/database-schema.json).\n`;
}
export function generatedArtifacts(root = projectRoot) {
  const spec = generateOpenApi(root);
  const rows = Object.entries(spec.paths).flatMap(([url, methods]) =>
    Object.entries(methods).map(([method, operation]) => {
      const authentication = operation.security.length
        ? operation.security
            .map((s) => Object.keys(s).join(" + ") || "native body grant")
            .join(" / ")
        : operation["x-signed-document-capability"]
          ? "подписанная URL"
          : "публичный / provider envelope";
      return `| ${method.toUpperCase()} | \`${url}\` | ${authentication} | ${operation["x-request-contract"] ? "strict Zod" : operation["x-request-schema-status"] === "provider-owned" ? "provider JSON" : "без DTO тела"} | ${operation["x-response-schema-status"].startsWith("static") ? "TS/handler-проекция" : operation["x-response-schema-status"].startsWith("open") ? "открытый JSON" : operation["x-response-schema-status"].startsWith("empty") ? "без тела" : "файл"} | [${operation["x-handler"].file.split("/").at(-1)}](../../${operation["x-handler"].file}) |`;
    }),
  );
  const routes = `# HTTP routes and DTO inventory\n\nGenerated with [OpenAPI](openapi.json): ${spec["x-inventory"].operations} operations, ${spec["x-inventory"].paths} paths, ${spec["x-inventory"].canonicalOperations} canonical operations and ${spec["x-inventory"].requestContractPatterns} strict DTO patterns. Handler AST evidence proves route presence; full business/ACL acceptance is tested separately.\n\nVersioned \`/api/v1/...\` and preserved \`/api/...\` paths share DTOs, authorization and command receipts. Unsupported versions fail closed with 404/API_VERSION_UNSUPPORTED. Breaking changes require a new version. Legacy removal has no announced date; previous-APK compatibility remains a separate acceptance gate. See [versioning and tracing policy](../API_VERSIONING_AND_TRACING_RU.md).\n\nRequest schemas are in \`components.schemas.Input_*\`; the exact source pattern is in \`x-request-contract\`. TS/handler response projections are not runtime validators. Open JSON does not promise a closed response shape. Security schemes describe credential transport and do not replace live session/role/context checks.\n\n| Method | Path | Authentication | Body | Response | Handler |\n|---|---|---|---|---|---|\n${rows.join("\n")}\n\nWebSocket \`/api/realtime\` and \`/api/v1/realtime\` are described separately in \`x-realtime\`; they are not REST GET operations.\n`;
  return new Map([
    ["docs/api/openapi.json", JSON.stringify(spec, null, 2) + "\n"],
    [
      "docs/api/database-schema.json",
      JSON.stringify(relationalInventory(root), null, 2) + "\n",
    ],
    ["docs/DATABASE_ERD.md", generateErd(root)],
    ["docs/api/ROUTES.md", routes],
  ]);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const check = process.argv.includes("--check");
  for (const [name, content] of generatedArtifacts()) {
    const file = path.join(projectRoot, name);
    if (check) {
      if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== content)
        throw Error(`GENERATED_ARTIFACT_STALE:${name}`);
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    console.log(`${check ? "Verified" : "Generated"} ${name}`);
  }
}
