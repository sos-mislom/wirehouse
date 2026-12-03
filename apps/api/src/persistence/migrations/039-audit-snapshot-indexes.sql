-- Request snapshots read the latest 200 entries in insertion order.
CREATE INDEX audit_log_sequence_idx ON warehouse.audit_log (_sequence);

-- Meter reading and document snapshots also retain older photo corrections.
CREATE INDEX audit_log_reading_photo_idx ON warehouse.audit_log (_sequence)
  WHERE action = 'reading_photo_corrected' AND entity_type = 'reading_submissions';
