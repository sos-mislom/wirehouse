import { MAX_ATTACHMENT_BYTES } from '../../../../packages/contracts/src/domain.js';
import { businessError } from '../domain/accounting.js';
import { config } from '../config.js';
import { requireUploadMime } from './upload-policy.js';

// User attachments allow more formats than document/photo uploads, but still
// require an exact Base64 representation and the same decoded byte limit.
export function decodeAttachmentContent(value, maxBytes = MAX_ATTACHMENT_BYTES) {
  if (typeof value !== 'string' || !value.length)
    throw businessError('Некорректное содержимое файла');
  if (value.length > Math.ceil(maxBytes / 3) * 4)
    throw businessError('Размер файла превышает допустимый', 413, 'FILE_TOO_LARGE');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value))
    throw businessError('Некорректное содержимое файла');
  const content = Buffer.from(value, 'base64');
  if (!content.length || content.toString('base64') !== value)
    throw businessError('Некорректное содержимое файла');
  if (content.length > maxBytes)
    throw businessError('Размер файла превышает допустимый', 413, 'FILE_TOO_LARGE');
  return content;
}

export function decodeAttachmentUpload(body, policy = config.uploadPolicies.ticketAttachments) {
  requireUploadMime(policy, body.mimeType);
  return decodeAttachmentContent(body.contentBase64, policy.maxBytes);
}
