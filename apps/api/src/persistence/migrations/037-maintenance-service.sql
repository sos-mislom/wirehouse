-- Catalog classification only. Existing schedules/tasks stay unclassified;
-- service_id, work logs, workflows, rates and financial records are untouched.
ALTER TABLE warehouse.maintenance_plans
 ADD COLUMN service_id text,
 ADD CONSTRAINT maintenance_service_context FOREIGN KEY(service_id,property_id)
 REFERENCES warehouse.service_catalog(id,property_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX maintenance_service_lookup ON warehouse.maintenance_plans(property_id,service_id);

ALTER TABLE warehouse.tickets
 ADD COLUMN maintenance_service_id text,
 ADD CONSTRAINT maintenance_ticket_service_context FOREIGN KEY(maintenance_service_id,property_id)
 REFERENCES warehouse.service_catalog(id,property_id) DEFERRABLE INITIALLY DEFERRED,
 ADD CONSTRAINT maintenance_ticket_service_plan CHECK(maintenance_service_id IS NULL OR maintenance_plan_id IS NOT NULL);
CREATE INDEX maintenance_ticket_service_lookup ON warehouse.tickets(property_id,maintenance_service_id)
 WHERE maintenance_service_id IS NOT NULL;

CREATE FUNCTION warehouse.protect_maintenance_service() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.maintenance_service_id IS DISTINCT FROM OLD.maintenance_service_id THEN
  RAISE EXCEPTION 'Issued maintenance service classification is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER maintenance_ticket_service_immutable BEFORE UPDATE OF maintenance_service_id ON warehouse.tickets
 FOR EACH ROW EXECUTE FUNCTION warehouse.protect_maintenance_service();
