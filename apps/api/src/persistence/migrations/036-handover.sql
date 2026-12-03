-- A separate operational process. No accounting documents or postings are created.
CREATE UNIQUE INDEX handover_unit_context_unique ON warehouse.units(id,property_id);
CREATE UNIQUE INDEX handover_lease_context_unique ON warehouse.leases(id,unit_id);
CREATE UNIQUE INDEX handover_document_version_unique ON warehouse.entity_documents(id,version);

CREATE TABLE warehouse.handover_inspections (
 id text PRIMARY KEY, property_id text NOT NULL, unit_id text NOT NULL, lease_id text NOT NULL,
 title text NOT NULL, status text NOT NULL, created_by text NOT NULL,
 request_id text NOT NULL, request_hash text NOT NULL, revision integer NOT NULL,
 participant_ids jsonb NOT NULL, checklist jsonb NOT NULL, act_snapshot jsonb,
 planned_at timestamptz NOT NULL, inspected_at timestamptz, corrected_at timestamptz,
 signed_at timestamptz, signed_by text, keys_transferred_at timestamptz,
 keys_transferred_by text, keys_comment text,
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 _sequence bigserial NOT NULL UNIQUE,
 CHECK(revision>0), CHECK(status IN ('planned','inspected','defects','corrected','act_signed','keys_transferred')),
 CHECK(jsonb_typeof(participant_ids)='array'), CHECK(jsonb_typeof(checklist)='array'),
 CHECK(status NOT IN ('act_signed','keys_transferred') OR (signed_at IS NOT NULL AND signed_by IS NOT NULL AND act_snapshot IS NOT NULL)),
 CHECK(status<>'keys_transferred' OR (keys_transferred_at IS NOT NULL AND keys_transferred_by IS NOT NULL AND keys_comment IS NOT NULL)),
 CHECK(keys_transferred_at IS NULL OR keys_transferred_at>=signed_at),
 FOREIGN KEY(property_id) REFERENCES warehouse.properties(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(unit_id) REFERENCES warehouse.units(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(lease_id) REFERENCES warehouse.leases(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(unit_id,property_id) REFERENCES warehouse.units(id,property_id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(lease_id,unit_id) REFERENCES warehouse.leases(id,unit_id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(created_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(signed_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(keys_transferred_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 UNIQUE(created_by,request_id)
);
CREATE INDEX handover_inspections_context ON warehouse.handover_inspections(property_id,unit_id,lease_id,status,planned_at);

CREATE TABLE warehouse.handover_defects (
 id text PRIMARY KEY, inspection_id text NOT NULL, title text NOT NULL, description text NOT NULL,
 checklist_item_id text, status text NOT NULL, responsible_id text, ticket_id text,
 created_by text NOT NULL, request_id text NOT NULL, request_hash text NOT NULL,
 due_at timestamptz, resolved_at timestamptz, resolved_by text, verified_at timestamptz, verified_by text,
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 _sequence bigserial NOT NULL UNIQUE,
 CHECK(status IN ('open','resolved','verified')),
 FOREIGN KEY(inspection_id) REFERENCES warehouse.handover_inspections(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(responsible_id) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(ticket_id) REFERENCES warehouse.tickets(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(created_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(resolved_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(verified_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 UNIQUE(inspection_id,created_by,request_id)
);
CREATE INDEX handover_defects_due ON warehouse.handover_defects(inspection_id,status,due_at);

CREATE TABLE warehouse.handover_documents (
 id text PRIMARY KEY, inspection_id text NOT NULL, defect_id text, document_id text NOT NULL,
 document_version integer NOT NULL, purpose text NOT NULL, snapshot jsonb NOT NULL,
 linked_by text NOT NULL, created_at timestamptz NOT NULL,
 _sequence bigserial NOT NULL UNIQUE,
 CHECK(document_version>0), CHECK(purpose IN ('photo','act')), CHECK(jsonb_typeof(snapshot)='object'),
 FOREIGN KEY(inspection_id) REFERENCES warehouse.handover_inspections(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(defect_id) REFERENCES warehouse.handover_defects(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(document_id) REFERENCES warehouse.entity_documents(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(document_id,document_version) REFERENCES warehouse.entity_documents(id,version) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(linked_by) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX handover_document_link_unique ON warehouse.handover_documents(inspection_id,coalesce(defect_id,''),document_id,document_version,purpose);

CREATE TABLE warehouse.handover_events (
 id text PRIMARY KEY, inspection_id text NOT NULL, defect_id text,
 actor_id text NOT NULL, actor_name text NOT NULL, type text NOT NULL, reason text NOT NULL,
 revision integer NOT NULL, changes jsonb NOT NULL,
 occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL,
 _sequence bigserial NOT NULL UNIQUE,
 CHECK(revision>0), CHECK(jsonb_typeof(changes)='object'),
 FOREIGN KEY(inspection_id) REFERENCES warehouse.handover_inspections(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(defect_id) REFERENCES warehouse.handover_defects(id) DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(actor_id) REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 UNIQUE(inspection_id,revision)
);
CREATE INDEX handover_events_history ON warehouse.handover_events(inspection_id,revision);
CREATE TRIGGER handover_events_append_only BEFORE UPDATE OR DELETE ON warehouse.handover_events FOR EACH ROW EXECUTE FUNCTION warehouse.protect_history();
CREATE TRIGGER handover_documents_append_only BEFORE UPDATE OR DELETE ON warehouse.handover_documents FOR EACH ROW EXECUTE FUNCTION warehouse.protect_history();
CREATE TRIGGER handover_defects_no_delete BEFORE DELETE ON warehouse.handover_defects FOR EACH ROW EXECUTE FUNCTION warehouse.protect_history();
CREATE TRIGGER handover_inspections_no_delete BEFORE DELETE ON warehouse.handover_inspections FOR EACH ROW EXECUTE FUNCTION warehouse.protect_history();

CREATE FUNCTION warehouse.protect_signed_handover() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status='keys_transferred' AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Completed handover is immutable' USING ERRCODE='23514';
 END IF;
 IF OLD.status='act_signed' AND (
  NEW.status NOT IN ('act_signed','keys_transferred') OR
  (to_jsonb(NEW)-ARRAY['status','keys_transferred_at','keys_transferred_by','keys_comment','revision','updated_at']) IS DISTINCT FROM
  (to_jsonb(OLD)-ARRAY['status','keys_transferred_at','keys_transferred_by','keys_comment','revision','updated_at'])
 ) THEN RAISE EXCEPTION 'Signed handover facts are immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER handover_signed_facts BEFORE UPDATE ON warehouse.handover_inspections FOR EACH ROW EXECUTE FUNCTION warehouse.protect_signed_handover();
