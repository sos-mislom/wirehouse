-- Empty selectors preserve legacy announcements. A recipient snapshot is only
-- written by an explicit preview-confirmed publication, never by migration.
ALTER TABLE warehouse.announcements
 ADD COLUMN filters jsonb NOT NULL DEFAULT '{"buildingIds":[],"roles":[],"userIds":[]}'::jsonb CHECK(jsonb_typeof(filters)='object'),
 ADD COLUMN recipient_ids jsonb CHECK(recipient_ids IS NULL OR jsonb_typeof(recipient_ids)='array'),
 ADD COLUMN publication_revision integer NOT NULL DEFAULT 0 CHECK(publication_revision>=0),
 ADD COLUMN published_at timestamptz;
CREATE INDEX announcements_property_published ON warehouse.announcements(property_id,published,expires_at);
ALTER TABLE warehouse.notification_preferences DROP CONSTRAINT notification_preferences_category_check;
ALTER TABLE warehouse.notification_preferences ADD CONSTRAINT notification_preferences_category_check CHECK(category IN ('tickets','messages','readings','billing','documents','announcements'));
