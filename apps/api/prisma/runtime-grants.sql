-- Apply as the schema owner with psql variables app_schema and runtime_role.
-- The target role must already exist and must not inherit ownership.
GRANT USAGE ON SCHEMA :"app_schema" TO :"runtime_role";
GRANT SELECT (id, username, password_hash, role, active), UPDATE (updated_at)
    ON TABLE :"app_schema".users TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE :"app_schema".auth_sessions, :"app_schema".auth_login_limits, :"app_schema".auth_mfa_challenges
    TO :"runtime_role";
GRANT SELECT, UPDATE ON TABLE :"app_schema".admin_mfa TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE ON TABLE :"app_schema".auth_recovery_codes TO :"runtime_role";
GRANT INSERT, SELECT (id) ON TABLE :"app_schema".audit_events TO :"runtime_role";
GRANT USAGE ON SEQUENCE :"app_schema".auth_sessions_id_seq, :"app_schema".audit_events_id_seq TO :"runtime_role";
GRANT SELECT (id, employee_code, name, position, active, version, user_id, updated_at),
    INSERT (employee_code, name, position),
    UPDATE (employee_code, name, position, active)
    ON TABLE :"app_schema".employees TO :"runtime_role";
GRANT EXECUTE ON FUNCTION :"app_schema".provision_employee_account(BIGINT, INTEGER, TEXT, TEXT) TO :"runtime_role";
