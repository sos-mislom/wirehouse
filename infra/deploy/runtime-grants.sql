-- Run as the migration owner in the application database, passing a dedicated
-- unprivileged LOGIN as the psql variable runtime_role. Apply after migrations.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
SELECT 1 / (CASE WHEN rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
                      AND oid <> (SELECT datdba FROM pg_database WHERE datname=current_database())
                      AND oid <> (SELECT nspowner FROM pg_namespace WHERE nspname='warehouse')
                      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
                      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='warehouse' AND c.relowner=r.oid)
                 THEN 1 ELSE 0 END) AS is_dedicated_login FROM pg_roles r WHERE rolname=:'runtime_role';
REVOKE ALL ON SCHEMA warehouse FROM :"runtime_role";
REVOKE ALL ON ALL TABLES IN SCHEMA warehouse FROM :"runtime_role";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA warehouse FROM :"runtime_role";
GRANT USAGE ON SCHEMA warehouse TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA warehouse TO :"runtime_role";
GRANT USAGE ON ALL SEQUENCES IN SCHEMA warehouse TO :"runtime_role";
REVOKE INSERT, UPDATE, DELETE ON warehouse.schema_migrations, warehouse.storage_control FROM :"runtime_role";
REVOKE UPDATE, DELETE ON warehouse.audit_log, warehouse.service_acts, warehouse.handover_events, warehouse.handover_documents FROM :"runtime_role";
-- PostgreSQL error text/DETAIL can include an invalid value or whole row.
-- The API records SQLSTATE and request IDs for those errors. Keep server-wide
-- diagnostics and fatal backend failures; change only new API connections in
-- the current database, independently of other databases or maintenance jobs.
SELECT set_config('bytrix.runtime_role', :'runtime_role', true);
DO $privacy$
DECLARE option record;
BEGIN
  FOR option IN SELECT * FROM (VALUES
    ('log_statement', 'none'), ('log_min_error_statement', 'panic'),
    ('log_min_messages', 'fatal'), ('log_error_verbosity', 'terse'),
    ('log_parameter_max_length', '0'), ('log_parameter_max_length_on_error', '0'),
    ('log_min_duration_statement', '-1'), ('log_min_duration_sample', '-1'),
    ('log_transaction_sample_rate', '0')
  ) AS options(name, value)
  LOOP
    EXECUTE format('ALTER ROLE %I IN DATABASE %I SET %I TO %L',
      current_setting('bytrix.runtime_role'), current_database(), option.name, option.value);
  END LOOP;
END
$privacy$;
COMMIT;
