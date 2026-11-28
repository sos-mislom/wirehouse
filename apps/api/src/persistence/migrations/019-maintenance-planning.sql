-- Additive planning fields. Existing task identities, dates and history are untouched.
ALTER TABLE warehouse.maintenance_plans
  ADD COLUMN plan_year integer,
  ADD COLUMN quantity numeric DEFAULT 1,
  ADD COLUMN responsible_team_id text,
  ADD COLUMN norm_hours numeric DEFAULT 0,
  ADD COLUMN materials text DEFAULT '',
  ADD COLUMN qualification text DEFAULT '';

UPDATE warehouse.maintenance_plans SET plan_year = extract(year FROM next_date)::integer;

ALTER TABLE warehouse.maintenance_plans
  ADD CONSTRAINT maintenance_plan_year_range CHECK (plan_year BETWEEN 1900 AND 9999),
  ADD CONSTRAINT maintenance_plan_quantity_range CHECK (quantity > 0 AND quantity <= 1000000000),
  ADD CONSTRAINT maintenance_plan_norm_hours_range CHECK (norm_hours >= 0 AND norm_hours <= 1000000),
  ADD CONSTRAINT maintenance_plan_materials_length CHECK (length(materials) <= 10000),
  ADD CONSTRAINT maintenance_plan_qualification_length CHECK (length(qualification) <= 10000),
  ADD CONSTRAINT maintenance_plan_responsible_team_fk FOREIGN KEY (responsible_team_id)
    REFERENCES warehouse.service_teams(id) DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX maintenance_plan_year_team ON warehouse.maintenance_plans(property_id, plan_year, responsible_team_id);
