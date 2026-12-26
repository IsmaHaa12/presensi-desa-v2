-- Run as the dedicated non-login application owner via SET ROLE.
-- Required psql variables: app_schema, runtime_role. Scope this to a dedicated database.
\set ON_ERROR_STOP on
BEGIN;

SELECT EXISTS (
    SELECT FROM pg_roles r
    JOIN pg_namespace n ON n.nspname = :'app_schema'
    WHERE r.rolname = :'runtime_role' AND r.rolcanlogin AND NOT r.rolinherit
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT EXISTS (
          SELECT FROM pg_shdepend d
          WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o'
            AND (d.dbid = 0 OR d.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()))
      )
      AND n.nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user AND NOT rolcanlogin)
      AND NOT EXISTS (
          SELECT FROM pg_proc p WHERE p.pronamespace = n.oid AND p.prosecdef
            AND (p.proowner <> n.nspowner OR NOT EXISTS (
                SELECT FROM unnest(p.proconfig) AS c(setting)
                WHERE setting IN ('search_path=pg_catalog, pg_temp',
                                  format('search_path=pg_catalog, %I, pg_temp', :'app_schema'))
            ))
      )
) AS deployment_roles_ok \gset
\if :deployment_roles_ok
\else
DO $$ BEGIN RAISE EXCEPTION 'Application ownership or runtime membership is unsafe.'; END $$;
\endif

SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC, %I CASCADE', current_database(), :'runtime_role') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'runtime_role') \gexec
REVOKE ALL ON SCHEMA :"app_schema" FROM PUBLIC, :"runtime_role" CASCADE;
REVOKE ALL ON ALL TABLES IN SCHEMA :"app_schema" FROM PUBLIC, :"runtime_role" CASCADE;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA :"app_schema" FROM PUBLIC, :"runtime_role" CASCADE;
REVOKE ALL ON ALL ROUTINES IN SCHEMA :"app_schema" FROM PUBLIC, :"runtime_role" CASCADE;

-- Relation-level REVOKE does not remove independently granted column ACLs.
SELECT format('REVOKE ALL (%I) ON TABLE %I.%I FROM PUBLIC, %I CASCADE',
              a.attname, n.nspname, c.relname, :'runtime_role')
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid
WHERE n.nspname = :'app_schema' AND a.attnum > 0 AND NOT a.attisdropped
  AND EXISTS (
      SELECT FROM aclexplode(a.attacl) acl
      WHERE acl.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = :'runtime_role'))
  ) \gexec

-- Migrations SET ROLE to this owner before creating objects. Global PUBLIC
-- routine defaults cannot be overridden by an IN SCHEMA REVOKE alone.
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES REVOKE ALL ON ROUTINES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA :"app_schema" REVOKE ALL ON TABLES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA :"app_schema" REVOKE ALL ON SEQUENCES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA :"app_schema" REVOKE ALL ON ROUTINES FROM PUBLIC, :"runtime_role";

\ir runtime-grants.sql
COMMIT;
