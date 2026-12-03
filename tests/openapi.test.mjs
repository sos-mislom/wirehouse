import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { requestContracts } from "../packages/contracts/src/requests.ts";
import { tables } from "../apps/api/src/persistence/schema.js";
import {
  expandRoute,
  projectRoot,
  scanHandlers,
  routeHandler,
  canonicalSourceText,
  sourceSha256,
} from "../scripts/api-inventory.mjs";
import {
  generateOpenApi,
  generatedArtifacts,
  relationalInventory,
  registeredMigrations,
} from "../scripts/generate-openapi.mjs";

test("Documentation and provenance are identical for real LF and CRLF source checkouts", (t) => {
  const parent = path.resolve(".local/openapi-line-endings");
  fs.mkdirSync(parent, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(parent, "run-"));
  t.after(() => {
    assert.ok(
      fs.realpathSync(temporary).startsWith(fs.realpathSync(parent) + path.sep),
    );
    fs.rmSync(temporary, { recursive: true, force: true });
  });
  const files = new Set(
    generateOpenApi()["x-inventory"].sourceFiles.map((item) => item.file),
  );
  files.add("apps/api/src/persistence/migrate.js");
  for (const migration of registeredMigrations())
    files.add("apps/api/src/persistence/migrations/" + migration.name);
  const outputs = [];
  for (const ending of ["\n", "\r\n"]) {
    const root = path.join(temporary, ending === "\n" ? "lf" : "crlf");
    for (const file of files) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(
        target,
        canonicalSourceText(
          fs.readFileSync(path.join(projectRoot, file), "utf8"),
        ).replace(/\n/g, ending),
      );
    }
    outputs.push([...generatedArtifacts(root)]);
  }
  assert.deepEqual(outputs[0], outputs[1]);
  assert.equal(
    sourceSha256(Buffer.from("const x=1;\r\n")),
    sourceSha256("const x=1;\n"),
  );
  assert.notEqual(sourceSha256("const x=2;\n"), sourceSha256("const x=1;\n"));
});

test("OpenAPI covers every actual strict DTO and preserves input validation rather than guessed schemas", () => {
  const spec = generateOpenApi(),
    ids = new Set();
  assert.equal(spec.openapi, "3.1.1");
  assert.equal(
    spec["x-inventory"].requestContractPatterns,
    requestContracts.length,
  );
  assert.equal(
    spec["x-inventory"].operations,
    Object.values(spec.paths).reduce((n, p) => n + Object.keys(p).length, 0),
  );
  for (const contract of requestContracts)
    for (const route of expandRoute(contract.path)) {
      const op = spec.paths[route.template]?.[contract.method.toLowerCase()];
      assert.ok(op, `${contract.method} ${route.template}`);
      assert.equal(op["x-request-contract"].pattern, contract.path.source);
      const component = op.requestBody.content["application/json"].schema.$ref
          .split("/")
          .at(-1),
        schema = spec.components.schemas[component];
      // A discriminated input keeps every actual strict object alternative;
      // flattening it into a guessed object would lose its validation boundary.
      for (const branch of schema.anyOf ?? schema.oneOf ?? [schema]) {
        assert.equal(branch.type, "object", component);
        assert.equal(branch.additionalProperties, false, component);
      }
      assert.ok(schema["x-runtime-validation"].includes("Cross-field"));
      assert.ok(contract.path.test(route.sample));
    }
  const comments = spec.paths["/api/tickets/{id}/comments"].post,
    body =
      spec.components.schemas[
        comments.requestBody.content["application/json"].schema.$ref
          .split("/")
          .at(-1)
      ];
  assert.deepEqual(body.properties.audience.enum, ["internal", "client"]);
  assert.ok(body.required.includes("content"));
  for (const [p, methods] of Object.entries(spec.paths))
    for (const op of Object.values(methods)) {
      assert.ok(!ids.has(op.operationId), op.operationId);
      ids.add(op.operationId);
      const variables = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      assert.deepEqual(
        op.parameters.filter((p) => p.in === "path").map((p) => p.name),
        variables,
      );
      assert.ok(
        op.parameters
          .filter((p) => p.in === "path")
          .every((p) => p.required === true),
      );
      assert.ok(
        Object.keys(op.responses).some((k) => /^2(?:\d{2}|XX)$/.test(k)),
      );
    }
  const walk = (value) => {
    if (!value || typeof value !== "object") return;
    if (value.$ref) {
      assert.ok(value.$ref.startsWith("#/components/"), value.$ref);
      assert.ok(
        value.$ref
          .slice(2)
          .split("/")
          .reduce((v, p) => v?.[p], spec),
        value.$ref,
      );
    }
    for (const child of Object.values(value)) walk(child);
  };
  walk(spec);
});

test("Tenant password authentication documents its public challenge without inventing a user field", () => {
  const spec = generateOpenApi(),
    login = spec.paths["/api/auth/tenant/password-login"].post,
    verify = spec.paths["/api/auth/tenant/verify-password-2fa"].post;
  assert.deepEqual(login.security, []);
  assert.deepEqual(verify.security, []);
  assert.deepEqual(
    spec.components.schemas.TenantPasswordMfaChallenge.required,
    ["mfaRequired", "mfaToken"],
  );
  assert.equal(
    spec.components.schemas.TenantPasswordMfaChallenge.properties.user,
    undefined,
  );
  assert.ok(
    login.responses["200"].content["application/json"].schema.oneOf.some(
      (s) => s.$ref === "#/components/schemas/TenantPasswordMfaChallenge",
    ),
  );
});

test("Current operational and source-document routes have their real methods, query DTOs and empty diagnostic response", () => {
  const spec = generateOpenApi();
  for (const path of [
    "/api/system/observability",
    "/api/background-jobs",
    "/api/search",
    "/api/announcements/options",
    "/api/announcements/{id}",
    "/api/equipment-hierarchy",
    "/api/accounting/operations",
    "/api/accounting/reports/{id}",
  ]) {
    assert.ok(spec.paths[path]?.get, path);
    assert.ok(spec.paths[path.replace("/api/", "/api/v1/")]?.get, path);
  }
  assert.deepEqual(
    spec.paths["/api/diagnostics"].post.responses["204"].content,
    undefined,
  );
  assert.equal(spec.paths["/api/diagnostics"].post.responses["2XX"], undefined);
  assert.equal(
    spec.paths["/api/openapi.json"].head.responses["200"].content,
    undefined,
  );
  const query = spec.paths["/api/search"].get.parameters.filter(
    (p) => p.in === "query",
  );
  assert.deepEqual(query.find((p) => p.name === "kind").schema.enum, [
    "tickets",
    "tenants",
    "properties",
  ]);
  assert.equal(query.find((p) => p.name === "kind").required, true);
  assert.equal(query.find((p) => p.name === "q").schema.maxLength, 300);
  assert.equal(
    spec.paths["/api/search"].get.responses["200"].content["application/json"]
      .schema.$ref,
    "#/components/schemas/IndexedSearchResult",
  );
  assert.ok(spec.components.schemas.BackgroundJob.properties.lastSuccessAt);
  assert.ok(spec.components.schemas.BackgroundJobRun.properties.finishedAt);
});

test("Authentication, source exchange, signed links and idempotency describe distinct current security boundaries", () => {
  const spec = generateOpenApi();
  assert.deepEqual(spec.paths["/api/auth/staff/login"].post.security, []);
  assert.deepEqual(spec.paths["/api/auth/me"].get.security, [
    { UserAccessBearer: [] },
  ]);
  assert.deepEqual(
    spec.paths["/api/integrations/accounting/{id}/outbox/{id2}/ack"].post
      .security,
    [{ AccountingSourceBearer: [] }],
  );
  assert.ok(
    spec.paths["/api/auth/refresh"].post.security.some(
      (s) => s.RefreshCookie && s.CsrfHeader,
    ),
  );
  assert.deepEqual(spec.paths["/api/auth/csrf"].get.security, [
    { RefreshCookie: [] },
  ]);
  assert.deepEqual(spec.components.schemas.WebAuthenticationResult.not, {
    required: ["refreshToken"],
  });
  assert.ok(
    spec.components.schemas.NativeAuthenticationResult.required.includes(
      "refreshToken",
    ),
  );
  assert.match(spec.paths["/api/auth/refresh"].post.description, /rotationId/);
  const signed = spec.paths["/api/documents/access/{token}"].get;
  assert.deepEqual(signed.security, []);
  assert.equal(signed["x-signed-document-capability"].maxTtlSeconds, 300);
  assert.equal(
    signed["x-signed-document-capability"].currentSessionRequired,
    true,
  );
  assert.equal(
    spec.components.securitySchemes.RefreshCookie.name,
    "__Host-warehouse_refresh",
  );
  assert.ok(
    spec.paths["/api/tickets/{id}/comments"].post.parameters.some(
      (p) => p.name === "Idempotency-Key",
    ),
  );
  assert.ok(
    !spec.paths["/api/auth/staff/login"].post.parameters.some(
      (p) => p.name === "Idempotency-Key",
    ),
  );
  assert.ok(
    !spec.paths[
      "/api/integrations/accounting/{id}/messages"
    ].post.parameters.some((p) => p.name === "Idempotency-Key"),
  );
  assert.equal(spec.info.version, "v1");
  assert.equal(
    spec["x-version-policy"].incompatibleChangesRequireNewVersion,
    true,
  );
  assert.equal(spec["x-version-policy"].legacyRemovalDate, null);
  for (const [p, methods] of Object.entries(spec.paths)) {
    if (!p.startsWith("/api/") || p.startsWith("/api/v1/")) continue;
    for (const [method, canonical] of Object.entries(methods)) {
      const alias = spec.paths[p.replace(/^\/api\//, "/api/v1/")]?.[method];
      assert.ok(alias, `${method} ${p}`);
      assert.equal(alias["x-canonical-path"], p);
      assert.deepEqual(alias.security, canonical.security);
      assert.deepEqual(alias.parameters, canonical.parameters);
      assert.deepEqual(alias.requestBody, canonical.requestBody);
      assert.deepEqual(alias.responses, canonical.responses);
      assert.notEqual(alias.operationId, canonical.operationId);
    }
  }
  assert.ok(!Object.keys(spec.paths).some((p) => p.startsWith("/api/v2/")));
  assert.equal(spec["x-realtime"].versionedPath, "/api/v1/realtime");
  assert.equal(
    spec.components.responses.Forbidden.headers["X-Request-ID"].$ref,
    "#/components/headers/RequestId",
  );
  assert.equal(
    spec.components.schemas.ApiError.properties.requestId.format,
    "uuid",
  );
  assert.ok(!JSON.stringify(spec).includes("92.118.115.96"));
});

test("Handler inventory rejects invented routes and unsupported regex grammar; exact method/path branches are all represented", () => {
  assert.throws(() => expandRoute(/^\/api\/.+$/), /UNSUPPORTED_ROUTE_TOKEN/);
  assert.throws(() => expandRoute(/\/api\/tickets/), /UNANCHORED_ROUTE/);
  const expanded = expandRoute(
    /^\/api\/accounting\/(inbox|outbox)\/([a-zA-Z0-9-]+)\/retry$/,
  );
  assert.deepEqual(
    expanded.map((r) => r.template),
    ["/api/accounting/inbox/{id}/retry", "/api/accounting/outbox/{id}/retry"],
  );
  assert.equal(
    expandRoute(/^\/api\/dispatch\/teams(?:\/([a-zA-Z0-9-]+))?$/).length,
    2,
  );
  const handlers = scanHandlers();
  assert.throws(
    () => routeHandler(handlers, "/api/v1/invented-route"),
    /ROUTE_HANDLER_NOT_FOUND/,
  );
  const spec = generateOpenApi();
  for (const handler of handlers)
    for (const branch of handler.exactOperations)
      assert.ok(
        spec.paths[branch.path]?.[branch.method.toLowerCase()],
        `${branch.method} ${branch.path}`,
      );
});

test("Relational inventory includes SQL-only session/device repositories, composite ownership FKs and every business column", () => {
  const inventory = relationalInventory(),
    byName = new Map(inventory.tables.map((t) => [t.name, t]));
  assert.ok(inventory.foreignKeys.some(fk => fk.from === 'handover_documents' && fk.to === 'entity_documents' && fk.columns.join(',') === 'document_id,document_version' && fk.targetColumns.join(',') === 'id,version'), 'Table-level composite document pins must be inventoried');
  assert.ok(inventory.foreignKeys.some(fk => fk.from === 'handover_events' && fk.to === 'handover_inspections' && fk.columns.join(',') === 'inspection_id'), 'Unnamed table-level FKs must be inventoried');
  for (const name of [
    "auth_sessions",
    "auth_refresh_tokens",
    "auth_refresh_receipts",
    "auth_mfa_counters",
    "push_devices",
    "idempotency_keys",
    "schema_migrations",
    "realtime_state",
    "storage_control",
  ]) {
    assert.ok(byName.has(name), name);
    assert.equal(byName.get(name).businessSnapshot, false);
  }
  for (const [name, table] of Object.entries(tables))
    for (const c of table.columns)
      assert.ok(
        byName.get(name).columns.some((p) => p.sql === c.sql),
        `${name}.${c.sql}`,
      );
  assert.deepEqual(byName.get("auth_refresh_receipts").key, [
    "session_id",
    "rotation_id",
  ]);
  assert.ok(
    byName
      .get("auth_refresh_tokens")
      .columns.some((c) => c.name === "token_hash"),
  );
  assert.ok(
    !byName
      .get("auth_refresh_tokens")
      .columns.some((c) => c.name === "refresh_token"),
  );
  assert.ok(
    inventory.foreignKeys.some(
      (fk) =>
        fk.from === "push_devices" &&
        fk.columns.includes("auth_session_id") &&
        fk.to === "auth_sessions",
    ),
  );
  assert.equal(
    byName
      .get("notification_attempts")
      .columns.find((c) => c.name === "_sequence").type,
    "bigint",
  );
  assert.equal(
    byName
      .get("notification_attempts")
      .columns.find((c) => c.name === "_sequence").required,
    true,
  );
  assert.equal(
    byName.get("properties").columns.find((c) => c.name === "_sequence")
      .required,
    true,
  );
  assert.ok(
    inventory.foreignKeys.some(
      (fk) =>
        fk.from === "units" &&
        fk.to === "floors" &&
        fk.columns.join(",") === "floor_id,property_id",
    ),
  );
  assert.ok(
    inventory.foreignKeys.some(
      (fk) =>
        fk.from === "notification_events" &&
        fk.to === "ticket_comments" &&
        fk.columns.includes("comment_id"),
    ),
  );
  for (const fk of inventory.foreignKeys) {
    assert.equal(fk.columns.length, fk.targetColumns.length);
    assert.ok(byName.has(fk.to));
    assert.ok(byName.has(fk.from));
  }
});

test("Generated OpenAPI and database documentation are deterministic and checked in exactly", () => {
  const first = generatedArtifacts(),
    second = generatedArtifacts();
  assert.deepEqual(first, second);
  for (const [file, text] of first)
    assert.equal(
      fs.readFileSync(path.join(projectRoot, file), "utf8"),
      text,
      `${file}: run node scripts/generate-openapi.mjs`,
    );
});
