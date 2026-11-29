-- New tickets track explicit response/completion facts. Historical records are
-- deliberately not backfilled with guessed response timestamps.
CREATE TABLE warehouse.ticket_sla_tracks (
 _sequence bigint GENERATED ALWAYS AS IDENTITY,
 ticket_id text PRIMARY KEY REFERENCES warehouse.tickets(id) DEFERRABLE INITIALLY DEFERRED,
 reaction_base_due_at timestamptz NOT NULL, completion_base_due_at timestamptz NOT NULL,
 reacted_at timestamptz, completed_at timestamptz, closed_at timestamptz,
 pauses jsonb NOT NULL CHECK(jsonb_typeof(pauses)='array'), updated_at timestamptz NOT NULL
);
CREATE TABLE warehouse.ticket_sla_escalations (
 _sequence bigint GENERATED ALWAYS AS IDENTITY,
 id text PRIMARY KEY,
 ticket_id text NOT NULL REFERENCES warehouse.tickets(id) DEFERRABLE INITIALLY DEFERRED,
 key text NOT NULL UNIQUE, clock text NOT NULL CHECK(clock IN ('reaction','completion')),
 due_at timestamptz NOT NULL, created_at timestamptz NOT NULL
);
CREATE INDEX ticket_sla_escalations_ticket ON warehouse.ticket_sla_escalations(ticket_id,created_at);
ALTER TABLE warehouse.tickets ADD COLUMN parent_ticket_id text REFERENCES warehouse.tickets(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE warehouse.tickets ADD COLUMN parent_relation text CHECK(parent_relation IN ('parent','repeat'));
ALTER TABLE warehouse.tickets ADD CONSTRAINT tickets_parent_not_self CHECK(parent_ticket_id IS DISTINCT FROM id);
ALTER TABLE warehouse.tickets ADD CONSTRAINT tickets_parent_kind CHECK((parent_ticket_id IS NULL)=(parent_relation IS NULL));
CREATE INDEX tickets_parent ON warehouse.tickets(parent_ticket_id);
