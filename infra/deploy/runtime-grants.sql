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
COMMIT;
