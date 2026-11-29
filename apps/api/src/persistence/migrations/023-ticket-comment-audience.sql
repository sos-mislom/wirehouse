-- Historical messages were shared; do not invent an internal audience for them.
ALTER TABLE warehouse.ticket_comments
  ADD COLUMN audience text NOT NULL DEFAULT 'client'
  CHECK (audience IN ('internal','client'));
CREATE INDEX ticket_comments_audience ON warehouse.ticket_comments(ticket_id,audience,created_at);

-- Preserve the event audience across later changes of the recipient's role.
ALTER TABLE warehouse.notification_events
  ADD COLUMN audience text NOT NULL DEFAULT 'client'
  CHECK (audience IN ('internal','client'));
ALTER TABLE warehouse.notification_events
  ADD COLUMN comment_id text REFERENCES warehouse.ticket_comments(id)
  DEFERRABLE INITIALLY DEFERRED;
