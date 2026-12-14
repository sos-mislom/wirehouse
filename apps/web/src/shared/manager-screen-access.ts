import { hasPermission } from "../../../../packages/contracts/src/permissions.ts";
import type { ManagerScreen } from "./types";

type Subject = { role: string; permissions?: string[] | null };

export function canManageLeaseDocuments(user: Subject) {
  return ["admin", "manager"].includes(user.role) && hasPermission(user, "documents.write");
}

export function canAccessStaffTab(user: Subject, tab: string) {
  if (!["admin", "manager"].includes(user.role)) return false;
  return tab === "users"
    ? hasPermission(user, "users.manage")
    : tab === "access"
      ? hasPermission(user, "permissions.manage")
      : tab === "audit" && hasPermission(user, "audit.read");
}

type ImportAccess = { canImport?: boolean; exports?: readonly unknown[] };

export function canUseImport(user: Subject, overview?: ImportAccess | null) {
  return ["admin", "manager"].includes(user.role) && hasPermission(user, "imports.write") &&
    (user.role === "admin" || overview?.canImport === true);
}

export function canAccessManagerScreen(user: Subject, screen: ManagerScreen, overview?: ImportAccess | null) {
  if (!["admin", "manager"].includes(user.role) || !hasPermission(user, "workspace.read"))
    return false;
  switch (screen) {
    case "billing": return hasPermission(user, "finance.read");
    case "staff": return ["users", "access", "audit"].some((tab) => canAccessStaffTab(user, tab));
    case "staff-add": return hasPermission(user, "users.manage");
    case "system": return user.role === "admin";
    case "import": return canUseImport(user, overview) ||
      (hasPermission(user, "imports.write") && Boolean(overview?.exports?.length));
    case "property-add":
    case "unit-add":
    case "tenant-add": return hasPermission(user, "portfolio.write");
    case "lease-add": return hasPermission(user, "leases.write");
    case "ticket-create": return hasPermission(user, "tickets.write");
    default: return true;
  }
}
