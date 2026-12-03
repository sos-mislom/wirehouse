import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createUploadPolicies, documentMimeTypes } from '../apps/api/src/services/upload-policy.js';
import { decodeDocumentUpload, decodeSourceDocumentUpload } from '../apps/api/src/services/document-upload.js';
import { decodeAttachmentUpload } from '../apps/api/src/services/attachment-upload.js';
import { createDocumentsRegistryRoutes } from '../apps/api/src/routes/documents-registry.js';
import { createTicketsRoutes } from '../apps/api/src/routes/tickets.js';
import { createLeasesRoutes } from '../apps/api/src/routes/leases.js';
import { createAccessService } from '../apps/api/src/services/access.js';
import { createTenantsRoutes } from '../apps/api/src/routes/tenants.js';
import { config } from '../apps/api/src/config.js';
import { fixture } from './fixtures.mjs';
import { saveSource, rotateSourceToken, saveExternalLink } from '../apps/api/src/domain/accounting.js';

const narrowed = () => createUploadPolicies({
  DOCUMENT_UPLOAD_MAX_BYTES: '4', DOCUMENT_UPLOAD_ALLOWED_MIME_TYPES: 'text/plain',
  SOURCE_DOCUMENT_UPLOAD_MAX_BYTES: '8', SOURCE_DOCUMENT_UPLOAD_ALLOWED_MIME_TYPES: 'application/pdf',
  TICKET_ATTACHMENT_MAX_BYTES: '4', TICKET_ATTACHMENT_ALLOWED_MIME_TYPES: 'text/plain',
  BUSINESS_ATTACHMENT_MAX_BYTES: '4', BUSINESS_ATTACHMENT_ALLOWED_MIME_TYPES: 'text/plain',
});

test('Upload contours preserve existing defaults and cannot expand signatures or wire ceilings', () => {
  const p = createUploadPolicies();
  assert.equal(p.documents.maxBytes, 12 * 1024 * 1024);
  assert.equal(p.sourceDocuments.maxBytes, 12 * 1024 * 1024);
  assert.equal(p.ticketAttachments.maxBytes, 100 * 1024 * 1024);
  assert.equal(p.businessAttachments.maxBytes, 25 * 1024 * 1024);
  assert.deepEqual(p.documents.allowedMimeTypes, documentMimeTypes);
  assert.equal(p.ticketAttachments.allowedMimeTypes, null);
  for (const [key, value] of [
    ['DOCUMENT_UPLOAD_MAX_BYTES', '12582913'], ['SOURCE_DOCUMENT_UPLOAD_MAX_BYTES', '12582913'],
    ['TICKET_ATTACHMENT_MAX_BYTES', '104857601'], ['BUSINESS_ATTACHMENT_MAX_BYTES', '26214401'],
    ['DOCUMENT_UPLOAD_MAX_BYTES', '0'], ['DOCUMENT_UPLOAD_MAX_BYTES', '1.5'],
    ['DOCUMENT_UPLOAD_MAX_BYTES', ''], ['DOCUMENT_UPLOAD_MAX_BYTES', '1e3'],
    ['DOCUMENT_UPLOAD_ALLOWED_MIME_TYPES', '*'], ['DOCUMENT_UPLOAD_ALLOWED_MIME_TYPES', 'image/gif'],
    ['SOURCE_DOCUMENT_UPLOAD_ALLOWED_MIME_TYPES', 'application/pdf,application/pdf'],
    ['TICKET_ATTACHMENT_ALLOWED_MIME_TYPES', 'image/*'], ['TICKET_ATTACHMENT_ALLOWED_MIME_TYPES', ''],
    ['FILE_SCAN_MAX_BYTES', '1000'],
  ]) assert.throws(() => createUploadPolicies({ [key]: value }), Error, key);
  const complete = {
    DOCUMENT_UPLOAD_MAX_BYTES: '1000', SOURCE_DOCUMENT_UPLOAD_MAX_BYTES: '1000',
    TICKET_ATTACHMENT_MAX_BYTES: '1000', BUSINESS_ATTACHMENT_MAX_BYTES: '1000', FILE_SCAN_MAX_BYTES: '1000',
  };
  assert.equal(createUploadPolicies(complete).documents.maxBytes, 1000);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./apps/api/src/config.js')"], {
    encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', DOCUMENT_UPLOAD_MAX_BYTES: '0' },
  });
  assert.notEqual(child.status, 0, 'Invalid upload configuration fails during config import, before API startup');
  assert.match(child.stderr, /DOCUMENT_UPLOAD_MAX_BYTES must be an integer/);
});

test('Configured MIME and byte limits apply independently while source Base64 wrapping and signatures stay strict', () => {
  const p = narrowed();
  const text = { mimeType: 'text/plain', contentBase64: Buffer.from('1234').toString('base64') };
  assert.deepEqual(decodeDocumentUpload(text, undefined, p.documents), Buffer.from('1234'));
  assert.throws(() => decodeDocumentUpload({ ...text, contentBase64: Buffer.from('12345').toString('base64') }, undefined, p.documents), e => e.status === 413 && e.code === 'FILE_TOO_LARGE');
  assert.throws(() => decodeDocumentUpload({ ...text, mimeType: 'application/pdf' }, undefined, p.documents), e => e.code === 'FILE_TYPE_NOT_ALLOWED');
  const pdf = { mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1').toString('base64') + '\r\n' };
  assert.deepEqual(decodeSourceDocumentUpload(pdf, undefined, p.sourceDocuments), Buffer.from('%PDF-1'));
  assert.throws(() => decodeDocumentUpload(pdf), e => e.status === 400);
  assert.throws(() => decodeSourceDocumentUpload({ ...pdf, contentBase64: Buffer.from('wrong').toString('base64') }, undefined, p.sourceDocuments), e => e.code === 'FILE_SIGNATURE_MISMATCH');
  assert.throws(() => decodeSourceDocumentUpload(text, undefined, p.sourceDocuments), e => e.code === 'FILE_TYPE_NOT_ALLOWED');
  assert.deepEqual(decodeAttachmentUpload(text, p.ticketAttachments), Buffer.from('1234'));
  assert.throws(() => decodeAttachmentUpload({ ...text, mimeType: 'video/mp4' }, p.ticketAttachments), e => e.code === 'FILE_TYPE_NOT_ALLOWED');
  assert.throws(() => decodeAttachmentUpload({ ...text, contentBase64: 'MTIzNA==!!' }, p.businessAttachments), e => [400, 413].includes(e.status));
  assert.deepEqual(decodeAttachmentUpload({ ...text, mimeType: 'application/x-legacy-custom' }, createUploadPolicies().ticketAttachments), Buffer.from('1234'));
});

test('All document, ticket, lease and tenant-note upload handlers reject restricted types and oversize bytes before storage or metadata', async t => {
  const f = fixture(); t.after(f.cleanup);
  const saved = config.uploadPolicies; config.uploadPolicies = narrowed(); t.after(() => { config.uploadPolicies = saved; });
  const calls = [];
  const status = code => (res, body) => Object.assign(res, { status: code, body });
  const storage = { keyFor: (_, key) => key, put: async file => calls.push(file), delete: async () => calls.push('delete') };
  const common = {
    db: f.db, requireAuth: () => f.manager, fileStorage: storage, sanitizeFilename: x => x,
    documentPathFor: x => x, ensureDocumentWithinStorage: () => true,
    validateRequired: (body, keys) => keys.find(k => !body[k]), badRequest: status(400),
    forbidden: status(403), notFound: status(404), created: status(201), ok: status(200),
    conflict: (res, error) => status(error.status ?? 409)(res, { error: error.message }),
  };
  const ticket = f.db.createTicket({ unitId: f.unit.id, tenantId: f.tenant.id, leaseId: f.lease.id, assignedTo: f.worker.id, createdBy: f.manager.id, category: 'electrical', priority: 'medium', title: 'Upload', description: 'Policy' });
  const note = f.db.createTenantNote({ tenantId: f.tenant.id, title: 'Upload', content: 'Policy', authorId: f.manager.id });
  const { requireTenantScope } = createAccessService({ db: f.db, buildScopedCollections: () => ({ tenants: [f.tenant] }) });
  const handlers = [
    { path: '/api/documents', route: createDocumentsRegistryRoutes({ ...common, json: (res, code, body) => status(code)(res, body) }), catches: true },
    { path: `/api/tickets/${ticket.id}/attachments`, route: createTicketsRoutes({ ...common, getTicketForUser: (_, id) => f.db.getTicket(id), ticketAttachmentPathFor: x => x, ensureTicketAttachmentWithinStorage: () => true }) },
    { path: `/api/leases/${f.lease.id}/documents`, route: createLeasesRoutes({ ...common, requireLeaseDocumentAccess: () => ({ user: f.manager, lease: f.lease }) }) },
    { path: `/api/tenant-notes/${note.id}/attachments`, route: createTenantsRoutes({ ...common, requireTenantScope, getTenantForUser: () => f.tenant }) },
  ];
  const before = JSON.stringify(f.db.data);
  for (const handler of handlers) {
    for (const [mimeType, value, code] of [['application/pdf', '1234', 415], ['text/plain', '12345', 413]]) {
      const body = { name: 'Policy file', fileName: 'file.txt', mimeType, contentBase64: Buffer.from(value).toString('base64'), category: 'other', links: [{ entityType: 'units', entityId: f.unit.id, phase: 'general' }] };
      // Attachment contracts intentionally contain fewer fields than registry documents.
      if (handler.path !== '/api/documents') for (const key of ['name', 'links']) delete body[key];
      if (!handler.path.includes('/leases/') && handler.path !== '/api/documents') delete body.category;
      const req = Readable.from([Buffer.from(JSON.stringify(body))]);
      req.url = handler.path; req.method = 'POST'; req.headers = { 'content-type': 'application/json' };
      const res = {};
      const run = () => handler.route(req, res, new URL(handler.path, 'http://localhost'));
      if (handler.catches) { await run(); assert.equal(res.status, code, handler.path); }
      else await assert.rejects(run, e => e.status === code, handler.path);
      assert.deepEqual(calls, [], handler.path);
      assert.equal(JSON.stringify(f.db.data), before, handler.path);
    }
  }
});

test('Authenticated source uploads use their own policy without weakening source auth, isolation or wrapped Base64 transport', async t => {
  const f = fixture(); t.after(f.cleanup);
  const saved = config.uploadPolicies; config.uploadPolicies = narrowed(); t.after(() => { config.uploadPolicies = saved; });
  const source = saveSource(f.db, f.admin, null, { name: 'Source policy', environment: 'test', active: true });
  const { token } = rotateSourceToken(f.db, source.id);
  saveExternalLink(f.db, { sourceId: source.id, entityType: 'leases', externalId: 'native-lease', localId: f.lease.id, version: 1 });
  const writes = [];
  const route = createDocumentsRegistryRoutes({
    db: f.db, exchangeEnvironment: 'test', requireAuth: () => { throw Error('Machine route must authenticate its source'); },
    json: (res, code, body) => Object.assign(res, { status: code, body }),
    ok: (res, body) => Object.assign(res, { status: 200, body }), sanitizeFilename: x => x,
    fileStorage: { keyFor: (_, key) => key, put: async file => writes.push(file), delete: async () => writes.push('delete') },
  });
  const send = async (content, mimeType = 'application/pdf', credential = token) => {
    const body = { externalId: 'native-document', version: 1, name: 'Act.pdf', fileName: 'Act.pdf', mimeType, category: 'act', issuedOn: '2026-12-03', contentBase64: content, links: [{ entityType: 'leases', externalId: 'native-lease' }] };
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.url = `/api/integrations/accounting/${source.id}/documents`; req.method = 'POST';
    req.headers = { 'content-type': 'application/json', authorization: `Bearer ${credential}` };
    const res = {}; await route(req, res, new URL(req.url, 'http://localhost')); return res;
  };
  const before = JSON.stringify(f.db.data);
  const pdf = Buffer.from('%PDF-1').toString('base64') + '\r\n';
  assert.equal((await send(pdf, 'application/pdf', 'incorrect-token')).status, 401);
  assert.equal((await send(Buffer.from('text').toString('base64'), 'text/plain')).status, 415);
  assert.equal((await send(Buffer.from('%PDF-1234').toString('base64'))).status, 413);
  assert.deepEqual(writes, []); assert.equal(JSON.stringify(f.db.data), before);
  const accepted = await send(pdf);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.item.source, 'one_c');
  assert.deepEqual(writes[0].content, Buffer.from('%PDF-1'));
  assert.equal(f.db.data.entity_documents.length, 1);
});
