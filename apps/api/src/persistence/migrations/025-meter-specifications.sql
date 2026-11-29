ALTER TABLE warehouse.meters
  ADD COLUMN commissioned_on date,
  ADD COLUMN coefficient numeric NOT NULL DEFAULT 1 CHECK(coefficient>0 AND coefficient<=1000000),
  ADD COLUMN digits integer NOT NULL DEFAULT 12 CHECK(digits BETWEEN 1 AND 12),
  ADD COLUMN decimal_places integer NOT NULL DEFAULT 10 CHECK(decimal_places BETWEEN 0 AND 10),
  ADD COLUMN max_consumption numeric CHECK(max_consumption>0 AND max_consumption<=1000000000000);
ALTER TABLE warehouse.resource_readings
  ADD COLUMN coefficient numeric NOT NULL DEFAULT 1 CHECK(coefficient>0),
  ADD COLUMN raw_consumption numeric;
UPDATE warehouse.resource_readings SET raw_consumption=value-previous;
ALTER TABLE warehouse.reading_submissions ADD COLUMN meter_specification jsonb;
