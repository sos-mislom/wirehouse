-- Internal site-generated inspection protocols remain distinct from signed acts.
-- No existing handover, signature, keys or document is rewritten.
ALTER TABLE warehouse.handover_documents
 DROP CONSTRAINT handover_documents_purpose_check,
 ADD CONSTRAINT handover_documents_purpose_check CHECK(purpose IN ('photo','act','protocol')),
 ADD CONSTRAINT handover_protocol_revision CHECK(purpose<>'protocol' OR (
  defect_id IS NULL AND snapshot ? 'inspectionRevision' AND
  jsonb_typeof(snapshot->'inspectionRevision')='number' AND
  (snapshot->>'inspectionRevision') ~ '^[1-9][0-9]{0,9}$'
 ));
CREATE UNIQUE INDEX handover_protocol_revision_unique ON warehouse.handover_documents(inspection_id,(snapshot->>'inspectionRevision')) WHERE purpose='protocol';
CREATE UNIQUE INDEX handover_protocol_document_unique ON warehouse.handover_documents(document_id) WHERE purpose='protocol';
