import { MAX_ATTACHMENT_BYTES } from '../../../../packages/contracts/src/domain.js';

// Wire ceilings are kept stable for existing clients. Configuration can narrow
// a contour, never enable a new document signature or enlarge its wire format.
export const DOCUMENT_UPLOAD_CEILING = 12 * 1024 * 1024;
export const ATTACHMENT_UPLOAD_CEILING = MAX_ATTACHMENT_BYTES;
export const BUSINESS_ATTACHMENT_CEILING = 25 * 1024 * 1024;
export const documentMimeTypes = Object.freeze([
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'application/dxf', 'image/vnd.dxf',
]);

const exactMime = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;
function maxBytes(env, key, ceiling) {
  if (env[key] === undefined) return ceiling;
  const raw = String(env[key]).trim();
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > ceiling)
    throw new Error(`${key} must be an integer from 1 to ${ceiling}`);
  return value;
}
function mimeList(env, key, supported) {
  if (env[key] === undefined) return supported ?? null;
  const raw = String(env[key]).trim();
  if (raw === '*' && !supported) return null;
  const values = raw.split(',').map(value => value.trim().toLowerCase());
  if (!values.length || values.some(value => !exactMime.test(value)) ||
      new Set(values).size !== values.length ||
      supported && values.some(value => !supported.includes(value)))
    throw new Error(`${key} must list supported, distinct MIME types`);
  return Object.freeze(values);
}
export function createUploadPolicies(env = {}) {
  const contour = (prefix, ceiling, supported) => Object.freeze({
    maxBytes: maxBytes(env, `${prefix}_MAX_BYTES`, ceiling),
    allowedMimeTypes: mimeList(env, `${prefix}_ALLOWED_MIME_TYPES`, supported),
  });
  const policies = Object.freeze({
    documents: contour('DOCUMENT_UPLOAD', DOCUMENT_UPLOAD_CEILING, documentMimeTypes),
    sourceDocuments: contour('SOURCE_DOCUMENT_UPLOAD', DOCUMENT_UPLOAD_CEILING, documentMimeTypes),
    ticketAttachments: contour('TICKET_ATTACHMENT', ATTACHMENT_UPLOAD_CEILING),
    businessAttachments: contour('BUSINESS_ATTACHMENT', BUSINESS_ATTACHMENT_CEILING),
  });
  const scannerMax = maxBytes(env, 'FILE_SCAN_MAX_BYTES', Number.MAX_SAFE_INTEGER);
  if (env.FILE_SCAN_MAX_BYTES !== undefined &&
      Object.values(policies).some(policy => policy.maxBytes > scannerMax))
    throw new Error('FILE_SCAN_MAX_BYTES must cover every configured upload contour');
  return policies;
}
export function requireUploadMime(policy, mimeType) {
  // Legacy attachment endpoints accepted arbitrary MIME labels. Keep that
  // default unless an administrator explicitly supplies an allow-list.
  if (policy.allowedMimeTypes === null) return;
  if (typeof mimeType !== 'string' || !policy.allowedMimeTypes.includes(mimeType))
    throw Object.assign(new Error('Формат файла запрещён настройками загрузки'), {
      status: 415, code: 'FILE_TYPE_NOT_ALLOWED',
    });
}
