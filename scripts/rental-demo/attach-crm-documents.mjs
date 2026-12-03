import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { uuidV5, contentHash } from "./identity.mjs";
import { verifyAssets } from "./assets.mjs";
import { registerDocument } from "../../apps/api/src/domain/documents.js";
import { contextCan } from "../../apps/api/src/domain/context-access.js";

const digest = (data) => crypto.createHash("sha256").update(data).digest("hex");
/** Copies real, verified blank templates; never represents a signed native act. */
export async function attachCrmDocuments(
  db,
  dataset,
  hydration,
  bootstrap,
  storagePath,
  repositoryRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  ),
) {
  if (
    !storagePath ||
    hydration.namespace !== dataset.namespace ||
    bootstrap.namespace !== dataset.namespace ||
    hydration.baseIdentityHash !== bootstrap.baseIdentityHash
  )
    throw Error("VERIFIED_DOCUMENT_SEED_SCOPE_REQUIRED");
  const verification = await verifyAssets(dataset, repositoryRoot);
  const assetHashes = new Map(
    verification.assets.map((asset) => [asset.key, asset.sha256]),
  );
  const actor = db.getById("users", bootstrap.admin.id);
  if (!actor || actor.role !== "admin")
    throw Error("VERIFIED_FIXTURE_ADMIN_REQUIRED");
  const root = path.resolve(storagePath);
  await fs.mkdir(root, { recursive: true });
  const receipts = [];
  if (typeof db.auditPage === "function") {
    for (let offset = 0; ; offset += 500) {
      const page = await db.auditPage({
        entityId: dataset.namespace,
        query: "rental_template_attached",
        limit: 500,
        offset,
      }, { fixtureReceipts: true });
      receipts.push(
        ...page.items.filter(
          (record) => record.action === "rental_template_attached",
        ),
      );
      if (page.items.length < 500) break;
    }
  } else
    receipts.push(
      ...db.data.audit_log.filter(
        (record) =>
          record.action === "rental_template_attached" &&
          record.entityId === dataset.namespace,
      ),
    );
  const old = new Map(
    receipts.map((record) => [record.changes.logicalId, record.changes]),
  );
  const result = {
    created: 0,
    preserved: 0,
    pending: [],
    documents: [],
    blankTemplatesOnly: true,
    signedNativeDocumentsClaimed: false,
    externalDelivery: false,
    productionWrites: false,
  };
  for (const template of dataset.records.documents) {
    const entityId =
      hydration.identities[`${template.entityType}/${template.entityId}`];
    if (!entityId || !db.getById(template.entityType, entityId)) {
      result.pending.push({
        logicalId: template.id,
        reason: "entity_not_imported_or_hydrated",
      });
      continue;
    }
    const source = path.resolve(
      repositoryRoot,
      "apps/api/assets/document-templates",
      template.sourceAssetKey,
    );
    const content = await fs.readFile(source),
      sha256 = digest(content);
    if (sha256 !== assetHashes.get(template.sourceAssetKey))
      throw Error("VERIFIED_TEMPLATE_CHANGED");
    const body = {
      name: template.fileName,
      category: template.category,
      mimeType: template.sourceAssetKey.endsWith(".pdf")
        ? "application/pdf"
        : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      accessLevel: "context",
      links: [{ entityType: template.entityType, entityId, phase: "general" }],
    };
    const definitionHash = contentHash({
      ...body,
      sha256,
      blank: true,
      nativeDocumentClaimed: false,
    });
    const previous = old.get(template.id);
    if (previous) {
      const document = db.getById("entity_documents", previous.documentId);
      if (
        previous.definitionHash !== definitionHash ||
        !document ||
        document.sha256 !== sha256
      )
        throw Error("TEMPLATE_RECEIPT_CONFLICT");
      const actual = await fs.readFile(path.join(root, document.storedName));
      if (digest(actual) !== sha256)
        throw Error("TEMPLATE_STORED_CONTENT_CHANGED");
      result.preserved++;
      result.documents.push({
        logicalId: template.id,
        documentId: document.id,
        sha256,
      });
      continue;
    }
    if (
      template.entityType === "personal_accounts" &&
      !contextCan(db, actor, "documents.write", template.entityType, entityId)
    ) {
      result.pending.push({
        logicalId: template.id,
        reason: "closed_account_is_read_only_use_native_historical_document",
      });
      continue;
    }
    const storedName =
      uuidV5(dataset.namespace, `blank-template/${template.id}`) +
      path.extname(template.sourceAssetKey);
    const target = path.join(root, storedName);
    try {
      await fs.writeFile(target, content, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (digest(await fs.readFile(target)) !== sha256)
        throw Error("TEMPLATE_STORAGE_IDENTITY_CONFLICT");
    }
    const document = registerDocument(
      db,
      actor,
      body,
      storedName,
      content.length,
      { sha256 },
    );
    db.audit(
      actor,
      "rental_template_attached",
      "rental_dataset",
      dataset.namespace,
      {
        logicalId: template.id,
        definitionHash,
        documentId: document.id,
        sha256,
        blank: true,
        nativeDocumentClaimed: false,
      },
    );
    result.created++;
    result.documents.push({
      logicalId: template.id,
      documentId: document.id,
      sha256,
    });
  }
  return result;
}
