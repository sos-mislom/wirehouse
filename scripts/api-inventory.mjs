import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import ts from "typescript";

export const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");
// Documentation provenance is portable across Git's LF/CRLF checkouts. This
// never changes the runtime migration checksum or any source file on disk.
export const canonicalSourceText = (value) =>
  (Buffer.isBuffer(value) ? value.toString("utf8") : value).replace(
    /\r\n/g,
    "\n",
  );
export const sourceSha256 = (value) => sha256(canonicalSourceText(value));
export const projectRoot = path.resolve(import.meta.dirname, "..");

// A bounded parser for anchored route regular expressions. It supports the
// actual router grammar: literals, finite alternatives, character classes and
// optional groups. Unsupported syntax fails instead of inventing a URL.
export function expandRoute(pattern) {
  const source = pattern instanceof RegExp ? pattern.source : pattern;
  if (!source.startsWith("^") || !source.endsWith("$"))
    throw Error(`UNANCHORED_ROUTE:${source}`);
  const body = source.slice(1, -1);
  let i = 0;
  const product = (a, b) => a.flatMap((x) => b.map((y) => [...x, ...y]));
  function alternatives(end = "") {
    let variants = [],
      sequence = [[]];
    while (i < body.length && body[i] !== end) {
      if (body[i] === "|") {
        variants.push(...sequence);
        sequence = [[]];
        i++;
        continue;
      }
      let atom;
      if (body[i] === "(") {
        i++;
        if (body.slice(i, i + 2) === "?:") i += 2;
        atom = alternatives(")");
        if (body[i++] !== ")")
          throw Error(`UNTERMINATED_ROUTE_GROUP:${source}`);
      } else if (body[i] === "[") {
        const start = i++;
        while (i < body.length && body[i] !== "]") {
          if (body[i] === "\\") i++;
          i++;
        }
        if (body[i++] !== "]" || !["+", "*"].includes(body[i]))
          throw Error(`UNSUPPORTED_ROUTE_CLASS:${source}`);
        i++;
        atom = [[{ pattern: body.slice(start, i) }]];
      } else if (body[i] === "\\") {
        i++;
        const value = body[i++];
        if (!value || /[dwsb]/i.test(value))
          throw Error(`UNSUPPORTED_ROUTE_ESCAPE:${source}`);
        atom = [[value]];
      } else {
        const value = body[i++];
        if (/[.*+?{}\[\]]/.test(value))
          throw Error(`UNSUPPORTED_ROUTE_TOKEN:${source}`);
        atom = [[value]];
      }
      if (body[i] === "?") {
        i++;
        atom = [[], ...atom];
      }
      sequence = product(sequence, atom);
      if (sequence.length > 256)
        throw Error(`EXCESSIVE_ROUTE_EXPANSION:${source}`);
    }
    return [...variants, ...sequence];
  }
  const variants = alternatives();
  if (i !== body.length) throw Error(`UNPARSED_ROUTE:${source}`);
  return variants.map((parts) => {
    const parameters = [];
    let template = "",
      sample = "";
    for (const part of parts) {
      if (typeof part === "string") {
        template += part;
        sample += part;
        continue;
      }
      const name = parameters.length ? `id${parameters.length + 1}` : "id";
      parameters.push({ name, pattern: `^${part.pattern}$` });
      template += `{${name}}`;
      sample += "fixture-id";
    }
    if (!new RegExp(source).test(sample))
      throw Error(`ROUTE_SAMPLE_MISMATCH:${source}`);
    return { template, sample, parameters };
  });
}

export function scanHandlers(root = projectRoot) {
  const directory = path.join(root, "apps/api/src/routes");
  const files = fs
    .readdirSync(directory)
    .filter((name) => name.endsWith(".js"))
    .sort()
    .map((name) => `apps/api/src/routes/${name}`);
  files.push("apps/api/src/index.js");
  return files.map((file) => {
    const text = canonicalSourceText(
        fs.readFileSync(path.join(root, file), "utf8"),
      ),
      ast = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      ),
      patterns = [],
      literals = new Set(),
      permissions = new Set(),
      exactOperations = [];
    const verb = (node) =>
        /^(?:method|request\.method)$/.test(node.getText(ast)),
      location = (node) =>
        /^(?:path|pathname|url\.pathname)$/.test(node.getText(ast));
    const conditions = (node) => {
      if (ts.isParenthesizedExpression(node))
        return conditions(node.expression);
      if (ts.isBinaryExpression(node)) {
        if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
          return conditions(node.left).flatMap((a) =>
            conditions(node.right).map((b) => ({
              methods: [...a.methods, ...b.methods],
              paths: [...a.paths, ...b.paths],
            })),
          );
        if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
          return [...conditions(node.left), ...conditions(node.right)];
        if (
          [
            ts.SyntaxKind.EqualsEqualsEqualsToken,
            ts.SyntaxKind.EqualsEqualsToken,
          ].includes(node.operatorToken.kind)
        ) {
          const pairs = [
            [node.left, node.right],
            [node.right, node.left],
          ];
          for (const [field, value] of pairs)
            if (ts.isStringLiteral(value)) {
              if (
                verb(field) &&
                /^(GET|POST|PUT|DELETE|PATCH|HEAD)$/.test(value.text)
              )
                return [{ methods: [value.text], paths: [] }];
              if (location(field) && value.text.startsWith("/"))
                return [{ methods: [], paths: [value.text] }];
            }
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "includes" &&
        ts.isArrayLiteralExpression(node.expression.expression) &&
        node.arguments.length === 1
      ) {
        const values = node.expression.expression.elements
          .filter(ts.isStringLiteral)
          .map((n) => n.text);
        if (verb(node.arguments[0]))
          return [
            {
              methods: values.filter((v) =>
                /^(GET|POST|PUT|DELETE|PATCH|HEAD)$/.test(v),
              ),
              paths: [],
            },
          ];
        if (location(node.arguments[0]))
          return [
            { methods: [], paths: values.filter((v) => v.startsWith("/")) },
          ];
      }
      return [{ methods: [], paths: [] }];
    };
    const visit = (node) => {
      if (ts.isIfStatement(node))
        for (const c of conditions(node.expression))
          for (const method of c.methods)
            for (const route of c.paths)
              exactOperations.push({
                method,
                path: route,
                line: ast.getLineAndCharacterOfPosition(node.pos).line + 1,
              });
      if (
        ts.isStringLiteral(node) &&
        (node.text.startsWith("/api/") || node.text === "/health")
      )
        literals.add(node.text);
      if (ts.isStringLiteral(node) && /^[a-z]+\.[a-z]+$/.test(node.text))
        permissions.add(node.text);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "match" &&
        node.arguments[0] &&
        ts.isRegularExpressionLiteral(node.arguments[0])
      ) {
        const raw = node.arguments[0].text,
          end = raw.lastIndexOf("/"),
          regex = new RegExp(raw.slice(1, end), raw.slice(end + 1));
        if (regex.source.startsWith("^") && regex.source.endsWith("$"))
          patterns.push({
            regex,
            line: ast.getLineAndCharacterOfPosition(node.pos).line + 1,
          });
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
    return {
      file,
      sha256: sourceSha256(text),
      text,
      patterns,
      literals: [...literals].sort(),
      permissions: [...permissions].sort(),
      exactOperations,
    };
  });
}
export function routeHandler(handlers, sample, expectedFile) {
  const matches = handlers.flatMap((handler) => {
    if (
      expectedFile &&
      handler.file !==
        (expectedFile === "index"
          ? "apps/api/src/index.js"
          : `apps/api/src/routes/${expectedFile}.js`)
    )
      return [];
    if (handler.literals.includes(sample))
      return [{ handler, evidence: { kind: "literal", value: sample } }];
    return handler.patterns
      .filter(({ regex }) => regex.test(sample))
      .map(({ regex, line }) => ({
        handler,
        evidence: { kind: "regex", value: regex.source, line },
      }));
  });
  if (!matches.length)
    throw Error(`ROUTE_HANDLER_NOT_FOUND:${sample}:${expectedFile ?? ""}`);
  // Exact literals are more specific than a broad sibling regex.
  return matches.sort(
    (a, b) =>
      Number(b.evidence.kind === "literal") -
      Number(a.evidence.kind === "literal"),
  )[0];
}

// Read/download/delete/bodyless endpoints have no JSON request DTO. These are
// reviewed against the handler source, not guessed from CRUD naming rules.
export const supplementaryOperations = [
  ["openapi", "GET", "/api/openapi.json", "public"],
  ["openapi", "HEAD", "/api/openapi.json", "public"],
  ["system", "GET", "/health", "public"],
  ["index", "GET", "/api/realtime/state"],
  ["system", "GET", "/api/system/readiness"],
  ["observability", "GET", "/api/system/observability"],
  ["background-jobs", "GET", "/api/background-jobs"],
  ["indexed-search", "GET", "/api/search"],
  ["system", "GET", "/api/auth/tenant/onboarding", "public"],
  ["system", "POST", "/api/integrations/telegram/webhook", "telegram"],
  ["system", "POST", "/api/integrations/vk/webhook", "vk"],
  ["authentication", "GET", "/api/auth/csrf", "refresh"],
  ["authentication", "GET", "/api/auth/me"],
  ["authentication", "GET", "/api/auth/session-users"],
  ["authentication", "GET", "/api/auth/sessions"],
  ["authentication", "GET", "/api/integrations/bot-links"],
  ["dashboard", "GET", "/api/dashboard/overview"],
  ["dashboard", "GET", "/api/notifications"],
  ["dashboard", "POST", "/api/notifications/{id}/read"],
  ["notification-settings", "GET", "/api/notifications/preferences"],
  ["notification-settings", "GET", "/api/notifications/deliveries"],
  ["announcements", "GET", "/api/announcements/options"],
  ["announcements", "GET", "/api/announcements/{id}"],
  ["equipment-hierarchy", "GET", "/api/equipment-hierarchy"],
  ["properties", "GET", "/api/properties"],
  ["properties", "DELETE", "/api/properties/{id}"],
  ["units", "GET", "/api/units"],
  ["units", "DELETE", "/api/units/{id}"],
  ["tenants", "GET", "/api/tenants"],
  ["tenants", "GET", "/api/tenants/{id}/detail"],
  ["tenants", "GET", "/api/tenant-notes/{id}/attachments"],
  ["tenants", "GET", "/api/tenant-notes/{id}/attachments/{id2}"],
  ["tenants", "DELETE", "/api/tenant-notes/{id}/attachments/{id2}"],
  ["tenants", "DELETE", "/api/tenants/{id}"],
  ["leases", "GET", "/api/leases"],
  ["leases", "GET", "/api/leases/{id}/document"],
  ["leases", "GET", "/api/leases/{id}/documents"],
  ["leases", "GET", "/api/leases/{id}/documents/{id2}"],
  ["leases", "DELETE", "/api/leases/{id}/documents/{id2}"],
  ["leases", "DELETE", "/api/leases/{id}"],
  ["tickets", "GET", "/api/tickets"],
  ["ticket-catalog", "GET", "/api/ticket-types"],
  ["ticket-oversight", "GET", "/api/tickets/oversight"],
  ["ticket-oversight", "GET", "/api/tickets/oversight.xlsx"],
  ["ticket-oversight", "GET", "/api/tickets/{id}/control"],
  ["tickets", "GET", "/api/tickets/{id}"],
  ["tickets", "GET", "/api/tickets/{id}/comments"],
  ["tickets", "GET", "/api/chat/comments"],
  ["tickets", "GET", "/api/tickets/{id}/attachments"],
  ["tickets", "GET", "/api/tickets/{id}/attachments/{id2}"],
  ["tickets", "DELETE", "/api/tickets/{id}/attachments/{id2}"],
  ["tickets", "GET", "/api/tickets/{id}/history"],
  ["billing", "GET", "/api/billing/invoices"],
  ["billing", "GET", "/api/billing/payments"],
  ["billing", "GET", "/api/billing/reconciliation"],
  ["billing", "GET", "/api/billing/reconciliation/export"],
  ["billing", "GET", "/api/billing/invoices/{id}/export"],
  ["billing", "GET", "/api/billing/invoices/{id}/closing-pack"],
  ["billing", "GET", "/api/meter-readings"],
  ["billing", "GET", "/api/checklist-templates"],
  ["operations", "GET", "/api/operations"],
  ["floorplan-preview", "GET", "/api/floorplans/{id}"],
  ["floorplan-preview", "GET", "/api/floorplans"],
  ["floorplan-preview", "GET", "/api/floorplans/{id}/full"],
  ["floorplan-preview", "GET", "/api/floorplans/{id}/thumbnail.svg"],
  ["handover", "GET", "/api/handovers"],
  ["handover", "GET", "/api/handovers/candidates"],
  ["handover", "GET", "/api/handovers/{id}"],
  ["platform", "GET", "/api/audit"],
  ["platform", "GET", "/api/structure"],
  ["platform", "GET", "/api/maintenance"],
  ...["buildings", "entrances", "floors"].map((kind) => [
    "platform",
    "DELETE",
    `/api/structure/${kind}/{id}`,
  ]),
  ["agenda", "GET", "/api/agenda"],
  ["agenda", "GET", "/api/agenda/export.ics"],
  ["business-workflows", "GET", "/api/dispatch"],
  ["business-workflows", "GET", "/api/readings"],
  ["business-workflows", "GET", "/api/tickets/{id}/workflow"],
  ["business-workflows", "GET", "/api/maintenance/progress"],
  ["business-workflows", "GET", "/api/maintenance/options"],
  ["business-workflows", "GET", "/api/maintenance/progress.xlsx"],
  ["maintenance-import", "GET", "/api/maintenance-import/template"],
  ["accounting", "GET", "/api/accounting"],
  ["accounting", "GET", "/api/accounting/exchange"],
  ["accounting", "GET", "/api/accounting/exchange.xlsx"],
  ["accounting", "GET", "/api/accounting/operations"],
  ["accounting", "GET", "/api/accounting/reports/{id}"],
  [
    "accounting",
    "GET",
    "/api/integrations/accounting/{id}/capabilities",
    "source",
  ],
  ["context-access", "GET", "/api/access/assignments"],
  ["context-access", "GET", "/api/access/participants"],
  ["documents-registry", "GET", "/api/documents"],
  ["documents-registry", "GET", "/api/documents/contexts"],
  ["documents-registry", "GET", "/api/documents/templates"],
  ["documents-registry", "GET", "/api/documents/templates/{id}/pdf"],
  ["documents-registry", "GET", "/api/documents/templates/{id}/docx"],
  ["documents-registry", "GET", "/api/documents/{id}"],
  ["documents-registry", "GET", "/api/documents/{id}/versions"],
  ["documents-registry", "GET", "/api/documents/{id}/file"],
  ["documents-registry", "GET", "/api/documents/access/{token}", "signed"],
  ["exports", "GET", "/api/exports/{id}"],
  ["exports", "GET", "/api/units/{id}/export"],
  ["imports", "GET", "/api/import-templates/{id}"],
  ["imports", "GET", "/api/import-approvals"],
  ["imports", "GET", "/api/import-batches"],
  ["imports", "GET", "/api/import-batches/{id}/audit-export"],
  ["imports", "POST", "/api/import-approvals/{id}/approve"],
  ["imports", "POST", "/api/import-approvals/{id}/reject"],
  ["imports", "POST", "/api/import-batches/{id}/rollback"],
];

export function readModelSchemas(root = projectRoot) {
  const files = [
      "read-models.ts",
      "operations-platform.ts",
      "lease-contract-type.ts",
      "auth-sessions.ts",
      "background-jobs.ts",
      "indexed-search.ts",
      "bot-links.ts",
    ],
    declarations = new Map(),
    result = {};
  for (const file of files) {
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(path.join(root, "packages/contracts/src", file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    for (const node of source.statements)
      if (ts.isTypeAliasDeclaration(node) &&
        (file !== "operations-platform.ts" || ["FloorPlan", "PlanGeometry"].includes(node.name.text)))
        declarations.set(node.name.text, { node: node.type, file });
  }
  const convert = (node) => {
    if (ts.isParenthesizedTypeNode(node)) return convert(node.type);
    if (ts.isUnionTypeNode(node)) return { anyOf: node.types.map(convert) };
    if (ts.isArrayTypeNode(node))
      return { type: "array", items: convert(node.elementType) };
    if (ts.isLiteralTypeNode(node)) {
      if (node.literal.kind === ts.SyntaxKind.NullKeyword)
        return { type: "null" };
      if (ts.isStringLiteral(node.literal))
        return { const: node.literal.text, type: "string" };
      if (ts.isNumericLiteral(node.literal))
        return { const: Number(node.literal.text), type: "number" };
    }
    if (ts.isTypeLiteralNode(node)) {
      const properties = {},
        required = [];
      for (const property of node.members) {
        if (!ts.isPropertySignature(property) || !property.type)
          throw Error(`UNSUPPORTED_RESPONSE_MEMBER:${node.getText()}`);
        const name = property.name.getText().replace(/^['"]|['"]$/g, "");
        properties[name] = convert(property.type);
        if (!property.questionToken) required.push(name);
      }
      return {
        type: "object",
        properties,
        ...(required.length ? { required } : {}),
      };
    }
    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName.getText();
      if (name === "Array")
        return { type: "array", items: convert(node.typeArguments[0]) };
      if (name === "Record")
        return {
          type: "object",
          additionalProperties: convert(node.typeArguments[1]),
        };
      if (declarations.has(name))
        return { $ref: `#/components/schemas/${name}` };
    }
    const type = {
      [ts.SyntaxKind.StringKeyword]: "string",
      [ts.SyntaxKind.NumberKeyword]: "number",
      [ts.SyntaxKind.BooleanKeyword]: "boolean",
      [ts.SyntaxKind.AnyKeyword]: null,
      [ts.SyntaxKind.UnknownKeyword]: null,
    }[node.kind];
    if (type) return { type };
    if (type === null) return {};
    // Unrepresented static TS shapes are deliberately open, never a fabricated
    // closed validator. Their source text remains visible for follow-up.
    return { "x-typescript-unrepresented": node.getText() };
  };
  for (const [name, { node, file }] of declarations)
    result[name] = {
      ...convert(node),
      "x-type-source": `packages/contracts/src/${file}`,
      "x-validation":
        "static TypeScript shape; not a runtime response validator",
    };
  return result;
}
