-- A legal party keeps its global identity across accounting sources. A second
-- source is linked explicitly and may reference it without replacing its data.
ALTER TABLE warehouse.external_links
  ADD COLUMN sync_mode text NOT NULL DEFAULT 'master'
  CHECK (sync_mode IN ('master', 'reference'));
ALTER TABLE warehouse.external_links ADD COLUMN source_snapshot jsonb
  CHECK (source_snapshot IS NULL OR jsonb_typeof(source_snapshot) = 'object');

-- Older ambiguous mappings had no selected writer. Do not pick one silently.
UPDATE warehouse.external_links AS link
SET sync_mode = 'reference'
FROM (
  SELECT entity_type, local_id FROM warehouse.external_links
  GROUP BY entity_type, local_id HAVING count(*) > 1
) AS ambiguous
WHERE link.entity_type = ambiguous.entity_type
  AND link.local_id = ambiguous.local_id;

-- Deferral allows an atomic ownership transfer irrespective of upsert order.
-- Reference rows yield NULLs and do not take a writer slot. These two generated
-- columns are database invariants, not application-controlled fields.
ALTER TABLE warehouse.external_links
  ADD COLUMN master_entity_type text GENERATED ALWAYS AS
    (CASE WHEN sync_mode = 'master' THEN entity_type END) STORED,
  ADD COLUMN master_local_id text GENERATED ALWAYS AS
    (CASE WHEN sync_mode = 'master' THEN local_id END) STORED,
  ADD CONSTRAINT external_link_single_master
    UNIQUE (master_entity_type, master_local_id) DEFERRABLE INITIALLY DEFERRED;
