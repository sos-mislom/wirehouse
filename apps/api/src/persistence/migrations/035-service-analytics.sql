-- Nullable metadata preserves all existing service/expense rows and work-log
-- JSON. No classification, rate/source inference or historic recalculation.
ALTER TABLE warehouse.service_catalog
 ADD COLUMN code text,
 ADD COLUMN parent_id text,
 ADD COLUMN unit text,
 ADD CONSTRAINT service_catalog_id_property UNIQUE(id,property_id),
 ADD CONSTRAINT service_code_format CHECK(code IS NULL OR code ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'),
 ADD CONSTRAINT service_unit_kind CHECK(unit IS NULL OR unit IN ('m2','equipment_unit','m3','kwh','hour','piece','fixed')),
 ADD CONSTRAINT service_parent_context FOREIGN KEY(parent_id,property_id)
 REFERENCES warehouse.service_catalog(id,property_id) DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX service_code_property_unique ON warehouse.service_catalog(property_id,lower(code)) WHERE code IS NOT NULL;
CREATE INDEX service_parent_lookup ON warehouse.service_catalog(property_id,parent_id);

CREATE FUNCTION warehouse.protect_service_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.code IS NOT NULL AND NEW.code IS DISTINCT FROM OLD.code THEN
  RAISE EXCEPTION 'Service code is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_code_immutable BEFORE UPDATE OF code ON warehouse.service_catalog
 FOR EACH ROW EXECUTE FUNCTION warehouse.protect_service_code();

CREATE FUNCTION warehouse.validate_service_tree() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_row warehouse.service_catalog%ROWTYPE; cyclic boolean;
BEGIN
 -- Waiting on an advisory lock does not refresh a REPEATABLE READ snapshot.
 -- Fail unsupported isolation explicitly rather than permit write skew.
 IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
  RAISE EXCEPTION 'Service hierarchy writes require READ COMMITTED isolation' USING ERRCODE='0A000';
 END IF;
 SELECT * INTO current_row FROM warehouse.service_catalog WHERE id=NEW.id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Serialize tree checks within an object, including direct concurrent SQL.
 PERFORM pg_advisory_xact_lock(hashtextextended('warehouse-service-tree:' || current_row.property_id,0));
 SELECT * INTO current_row FROM warehouse.service_catalog WHERE id=NEW.id;
 WITH RECURSIVE ancestors AS (
  SELECT id,parent_id,ARRAY[id] AS visited FROM warehouse.service_catalog
   WHERE id=current_row.parent_id AND property_id=current_row.property_id
  UNION ALL
  SELECT parent.id,parent.parent_id,ancestors.visited || parent.id FROM ancestors
   JOIN warehouse.service_catalog parent ON parent.id=ancestors.parent_id
   WHERE NOT parent.id=ANY(ancestors.visited)
 ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=current_row.id) INTO cyclic;
 IF cyclic THEN RAISE EXCEPTION 'Service hierarchy cycle' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER service_tree_acyclic AFTER INSERT OR UPDATE OF parent_id,property_id ON warehouse.service_catalog
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION warehouse.validate_service_tree();

ALTER TABLE warehouse.operating_expenses
 ADD COLUMN service_id text,
 ADD COLUMN cost_article text,
 ADD COLUMN period text,
 ADD CONSTRAINT expense_service_context FOREIGN KEY(service_id,property_id)
 REFERENCES warehouse.service_catalog(id,property_id) DEFERRABLE INITIALLY DEFERRED,
 ADD CONSTRAINT expense_cost_article CHECK(cost_article IS NULL OR (length(btrim(cost_article)) BETWEEN 1 AND 300)),
 ADD CONSTRAINT expense_period CHECK(period IS NULL OR period ~ '^\d{4}-(0[1-9]|1[0-2])$');
CREATE INDEX expense_service_period ON warehouse.operating_expenses(property_id,service_id,period);

CREATE FUNCTION warehouse.validate_work_log_services() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_row warehouse.tickets%ROWTYPE; log jsonb; field text; target text;
BEGIN
 SELECT * INTO current_row FROM warehouse.tickets WHERE id=NEW.id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 FOR log IN SELECT value FROM jsonb_array_elements(COALESCE(current_row.work_logs,'[]'::jsonb)) LOOP
  FOREACH field IN ARRAY ARRAY['serviceId','rateServiceId'] LOOP
   IF log ? field AND log->field <> 'null'::jsonb THEN
    target=log->>field;
    IF jsonb_typeof(log->field) <> 'string' OR NOT EXISTS(
     SELECT 1 FROM warehouse.service_catalog WHERE id=target AND property_id=current_row.property_id
    ) THEN RAISE EXCEPTION 'Work log service context mismatch' USING ERRCODE='23514'; END IF;
   END IF;
  END LOOP;
 END LOOP;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER work_log_service_context AFTER INSERT OR UPDATE OF work_logs,property_id ON warehouse.tickets
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION warehouse.validate_work_log_services();
