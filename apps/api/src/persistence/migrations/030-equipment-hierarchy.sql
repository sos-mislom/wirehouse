CREATE TABLE warehouse.equipment_zones (
 _sequence bigint GENERATED ALWAYS AS IDENTITY,
 id text PRIMARY KEY,property_id text NOT NULL REFERENCES warehouse.properties(id) DEFERRABLE INITIALLY DEFERRED,
 building_id text REFERENCES warehouse.buildings(id) DEFERRABLE INITIALLY DEFERRED,
 name text NOT NULL,description text NOT NULL,active boolean NOT NULL,
 created_by text REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL
);
CREATE TABLE warehouse.engineering_systems (
 _sequence bigint GENERATED ALWAYS AS IDENTITY,
 id text PRIMARY KEY,property_id text NOT NULL REFERENCES warehouse.properties(id) DEFERRABLE INITIALLY DEFERRED,
 unit_id text REFERENCES warehouse.units(id) DEFERRABLE INITIALLY DEFERRED,
 zone_id text REFERENCES warehouse.equipment_zones(id) DEFERRABLE INITIALLY DEFERRED,
 name text NOT NULL,description text NOT NULL,active boolean NOT NULL,
 created_by text REFERENCES warehouse.users(id) DEFERRABLE INITIALLY DEFERRED,
 created_at timestamptz NOT NULL,updated_at timestamptz NOT NULL,
 CHECK((unit_id IS NULL)<>(zone_id IS NULL))
);
ALTER TABLE warehouse.equipment ALTER COLUMN unit_id DROP NOT NULL;
ALTER TABLE warehouse.equipment ADD COLUMN zone_id text REFERENCES warehouse.equipment_zones(id) DEFERRABLE INITIALLY DEFERRED,
 ADD COLUMN system_id text REFERENCES warehouse.engineering_systems(id) DEFERRABLE INITIALLY DEFERRED,
 ADD CONSTRAINT equipment_one_location CHECK((unit_id IS NULL)<>(zone_id IS NULL));
CREATE INDEX engineering_systems_property_location ON warehouse.engineering_systems(property_id,unit_id,zone_id);
CREATE INDEX equipment_system ON warehouse.equipment(system_id);
CREATE INDEX equipment_zone ON warehouse.equipment(zone_id);
