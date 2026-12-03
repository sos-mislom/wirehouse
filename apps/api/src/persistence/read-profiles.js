import { tables } from "./schema.js";

const access = [
  "users",
  "properties",
  "units",
  "leases",
  "user_assignments",
  "personal_accounts",
  "accounting_sources",
];
// Workspace responses still need their related entities, but never the transport
// payloads or authentication challenges. Focused reads declare a smaller model.
const workspace = Object.keys(tables).filter(
  (name) =>
    !["exchange_inbox", "exchange_outbox", "auth_challenges"].includes(name),
);
export function readCollectionsFor(pathname) {
  if (/^\/api\/floorplans\/[a-zA-Z0-9-]+(?:\/thumbnail\.svg)?$/.test(pathname))
    return [...access, "floor_plans", "equipment", "floors", "entrances", "buildings"];
  if (/^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/capabilities$/.test(pathname))
    return ["users", "accounting_sources", "integration_reports"];
  if (/^\/api\/documents\/templates\/[a-z0-9-]+\/(pdf|docx)$/.test(pathname))
    return ["users"];
  if (pathname === "/api/auth/tenant/onboarding") return [];
  if (
    [
      "/api/auth/me",
      "/api/audit",
      "/api/accounting/exchange",
      "/api/system/readiness",
    ].includes(pathname)
  )
    return ["users"];
  if (pathname === "/api/structure")
    return [...access, "buildings", "entrances", "floors"];
  if (pathname === "/api/accounting")
    return [...access, "account_statements", "external_links"];
  if (pathname === "/api/operations" || pathname === "/api/readings")
    return [...workspace, "exchange_outbox"];
  if (pathname === "/api/maintenance")
    return [
      ...access,
      "tickets",
      "ticket_workflows",
      "estimates",
      "service_acts",
      "maintenance_templates",
      "materials",
      "contractors",
    ];
  return workspace;
}
