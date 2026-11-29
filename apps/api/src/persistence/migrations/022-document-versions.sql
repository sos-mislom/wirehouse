ALTER TABLE warehouse.entity_documents
  ADD COLUMN family_id text,
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD COLUMN previous_version_id text REFERENCES warehouse.entity_documents(id) DEFERRABLE INITIALLY DEFERRED,
  ADD COLUMN version_reason text,
  ADD COLUMN source text NOT NULL DEFAULT 'site',
  ADD COLUMN source_id text REFERENCES warehouse.accounting_sources(id) DEFERRABLE INITIALLY DEFERRED,
  ADD COLUMN source_external_id text,
  ADD COLUMN source_version integer,
  ADD COLUMN access_level text NOT NULL DEFAULT 'context',
  ADD COLUMN sha256 text,
  ADD COLUMN captured_at timestamptz,
  ADD COLUMN external_key text,
  ADD COLUMN capture_local_time text,
  ADD COLUMN source_payload_hash text,
  ADD COLUMN issued_on date;
UPDATE warehouse.entity_documents SET family_id=id;
ALTER TABLE warehouse.entity_documents
  ALTER COLUMN uploaded_by DROP NOT NULL,
  ALTER COLUMN family_id SET NOT NULL,
  ADD CONSTRAINT document_version_positive CHECK (version>0),
  ADD CONSTRAINT document_origin_valid CHECK (source IN ('site','one_c')),
  ADD CONSTRAINT document_access_valid CHECK (access_level IN ('context','staff')),
  ADD CONSTRAINT document_hash_valid CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT document_author_valid CHECK (uploaded_by IS NOT NULL OR (source='one_c' AND source_id IS NOT NULL)),
  ADD CONSTRAINT document_source_version_valid CHECK ((source='site' AND source_id IS NULL AND source_external_id IS NULL AND source_version IS NULL) OR (source='one_c' AND source_id IS NOT NULL AND source_external_id IS NOT NULL AND source_version>0)),
  ADD CONSTRAINT document_family_version_unique UNIQUE(family_id,version) DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX document_native_version_unique ON warehouse.entity_documents(source_id,source_external_id,source_version) WHERE source='one_c';
CREATE INDEX document_family_history ON warehouse.entity_documents(family_id,version DESC);
CREATE INDEX document_metadata_search ON warehouse.entity_documents USING gin(to_tsvector('simple',name || ' ' || category));
CREATE OR REPLACE FUNCTION warehouse.protect_native_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.source='one_c' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'NATIVE_DOCUMENT_IMMUTABLE' USING ERRCODE='23514'; END IF;
    IF ROW(NEW.family_id,NEW.version,NEW.previous_version_id,NEW.source,NEW.source_id,NEW.source_external_id,NEW.source_version,NEW.sha256,NEW.name,NEW.mime_type,NEW.url,NEW.external_key) IS DISTINCT FROM ROW(OLD.family_id,OLD.version,OLD.previous_version_id,OLD.source,OLD.source_id,OLD.source_external_id,OLD.source_version,OLD.sha256,OLD.name,OLD.mime_type,OLD.url,OLD.external_key) THEN
      RAISE EXCEPTION 'NATIVE_DOCUMENT_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_native_document BEFORE UPDATE OR DELETE ON warehouse.entity_documents FOR EACH ROW EXECUTE FUNCTION warehouse.protect_native_document();
