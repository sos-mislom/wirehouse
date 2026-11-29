-- Direct SQL repository; these lease/history rows are not rewritten by the
-- business snapshot. Reads/health probes never create a run or a success fact.
CREATE TABLE warehouse.background_jobs(
 name text PRIMARY KEY CHECK(name IN ('maintenance','notification_delivery','observability')),
 status text NOT NULL CHECK(status IN ('never','running','succeeded','failed')),
 run_id uuid,last_started_at timestamptz,last_success_at timestamptz,last_failure_at timestamptz,
 last_failure_code text,heartbeat_at timestamptz,lease_until timestamptz,
 consecutive_failures integer NOT NULL CHECK(consecutive_failures>=0),
 skipped_count bigint NOT NULL CHECK(skipped_count>=0),last_skipped_at timestamptz
);
CREATE TABLE warehouse.background_job_runs(
 id uuid PRIMARY KEY,job_name text NOT NULL REFERENCES warehouse.background_jobs(name),
 status text NOT NULL CHECK(status IN ('running','succeeded','failed','lease_expired')),
 started_at timestamptz NOT NULL,finished_at timestamptz,error_code text
);
CREATE INDEX background_job_runs_name_started ON warehouse.background_job_runs(job_name,started_at DESC);
