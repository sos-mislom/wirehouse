import { knownExchangeErrorCode } from "./exchange-error-codes.js";

// The journal retains identity, changed business fields and correlation IDs.
// Both explicit events and automatic row snapshots pass through this boundary.
const secrets = /password|secret|token|hash|base64|image|photo_?url|stored_?name|credential|authorization|cookie|private_?key/i;
const contact = /^(?:.*_)?(?:phone(?:_number)?|email(?:_address)?|contact_name|full_name|recipient_id|chat_id|otp(?:_code)?|one_time_code|verification_code|recovery_code|inn|snils|passport(?:_number)?)$/;
// User-authored free text can contain contact details alongside business data.
// The import workbook's human-readable changes field combines names, contacts
// and identifiers in a single sentence. Its structured summary can be retained.
const freeText = new Set(["content", "message", "body", "description", "note", "comment_text", "changes"]);
const errorFields = new Set(["error", "last_error", "rollback_error", "error_message", "error_code", "last_error_code"]);
// An external archive URL may itself be a signed access grant. Connector
// envelopes can contain provider-specific fields without a fixed vocabulary.
const privateEnvelope = /^(?:.*_)?(?:url|uri|payload)$/;

export function auditChanges(value) {
  if (Array.isArray(value)) return value.map(auditChanges);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const field = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    const hidden = secrets.test(key) || (typeof item !== "boolean" && (contact.test(field) || privateEnvelope.test(field))) ||
      (typeof item === "string" && freeText.has(field)) || (errorFields.has(field) && !knownExchangeErrorCode(item));
    return [key, hidden ? (item == null || item === "" ? null : "[скрыто]") : auditChanges(item)];
  }));
}

export function publicAuditEvent(event) {
  return { ...event, changes: auditChanges(event.changes) };
}

const receiptActions = new Set(["rental_seed_bootstrap", "rental_seed_created", "rental_template_attached", "rental_seed_command"]);

// Setup tools compare this SHA-256 of their fixture definition on retries.
// It is neither a login credential nor a digest of a user's password.
export function storedAuditChanges(entityType, action, changes) {
  const safe = auditChanges(changes);
  if (entityType === "rental_dataset" && receiptActions.has(action) &&
      typeof changes?.definitionHash === "string" && /^[a-f0-9]{64}$/.test(changes.definitionHash)) {
    safe.definitionHash = changes.definitionHash;
  }
  return safe;
}
