import crypto from "node:crypto";
import path from "node:path";
import { businessError } from "../domain/accounting.js";
import { registerDocument } from "../domain/documents.js";
import { submitReading } from "../domain/readings.js";
import { decodeDocumentUpload } from "./document-upload.js";

// The caller runs within the normal SQL request transaction. Domain checks run
// before any file is persisted; a failed write/notification restores the view.
// fileStorage.put also registers the existing SQL afterRollback cleanup.
export async function submitReadingWithPhoto({
  db,
  actor,
  body,
  fileStorage,
  sanitizeFilename,
  notifyReadingEvent = async () => {},
}) {
  if (!body.photo.mimeType.startsWith("image/"))
    throw businessError("Прикрепите фотографию прибора", 415);
  const document = {
    ...body.photo,
    name: body.photo.fileName,
    category: "photo",
    links: [{ entityType: "meters", entityId: body.meterId, phase: "general" }],
  };
  const content = decodeDocumentUpload(document);
  const storedName =
    crypto.randomUUID() + path.extname(sanitizeFilename(document.fileName));
  const key = fileStorage.keyFor("documents", storedName);
  const before = structuredClone(db.data);
  let persisted = false;
  try {
    const photo = registerDocument(
      db,
      actor,
      document,
      storedName,
      content.length,
      { sha256: crypto.createHash("sha256").update(content).digest("hex") },
    );
    const { photo: _photo, ...reading } = body;
    const item = submitReading(db, actor, {
      ...reading,
      photoDocumentId: photo.id,
    });
    // All current ACL, account, month and latest-reading checks have passed.
    await fileStorage.put({ key, content, contentType: document.mimeType });
    persisted = true;
    await notifyReadingEvent({
      submission: item,
      type: "reading_submitted",
      actor,
    });
    return item;
  } catch (error) {
    Object.assign(db.data, before);
    if (persisted) await fileStorage.delete({ key });
    throw error;
  }
}
