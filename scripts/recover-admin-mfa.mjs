import { config } from "../apps/api/src/config.js";
import { openDatabase } from "../apps/api/src/persistence/database.js";

// Operator-only, explicit recovery. It issues no access token and never skips
// the next mandatory enrollment. Run on the intended host with its DB env.
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== "--confirm-reset-mfa") {
  throw new Error(
    "Usage: node scripts/recover-admin-mfa.mjs --confirm-reset-mfa <admin-user-id>",
  );
}
const db = await openDatabase(config);
try {
  await db.requestScope({}, async () => {
    const user = db.getUserById(args[1]);
    if (!user || user.role !== "admin" || user.is_active !== 1)
      throw new Error("Active administrator not found");
    await db.authRevokeUserSessions(user.id, "operator_mfa_recovery");
    db.disableUserTotp(user.id);
    db.audit(user, "operator_mfa_recovery", "users", user.id, {
      operatorCommand: true,
      allSessionsRevoked: true,
      enrollmentRequired: true,
    });
  });
} finally {
  await db.close();
}
console.log(
  "MFA recovery completed. All sessions ended; password and new enrollment are required.",
);
