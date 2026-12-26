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
REVOKE INSERT (employee_code, name, position), UPDATE (active)
    ON TABLE :"app_schema".employees FROM :"runtime_role";
GRANT SELECT (id, employee_code, name, position, active, version, user_id, updated_at),
    UPDATE (employee_code, name, position)
    ON TABLE :"app_schema".employees TO :"runtime_role";
GRANT SELECT (employee_id, employed, effective_from, effective_to)
    ON TABLE :"app_schema".employee_employment_intervals TO :"runtime_role";
GRANT EXECUTE ON FUNCTION :"app_schema".apply_employment_change(bigint,bigint,bigint,integer,boolean,text,text,text)
    TO :"runtime_role";
GRANT EXECUTE ON FUNCTION :"app_schema".provision_employee_account(bigint,bigint,bigint,integer,text,text) TO :"runtime_role";
GRANT SELECT (id, token_digest, purpose, issued_at, expires_at, revoked_at, issuer_user_id),
    INSERT (token_digest, purpose, issued_at, expires_at, issuer_user_id), UPDATE (revoked_at)
    ON TABLE :"app_schema".qr_challenges TO :"runtime_role";
GRANT SELECT (challenge_id, employee_id), INSERT (challenge_id, employee_id)
    ON TABLE :"app_schema".attendance_qr_uses TO :"runtime_role";
GRANT SELECT (id, employee_id, business_date, check_in_at, check_out_at, status, scheduled_start_at, scheduled_end_at, grace_minutes),
    INSERT (employee_id, business_date, check_in_at, status, scheduled_start_at, scheduled_end_at, grace_minutes), UPDATE (check_out_at)
    ON TABLE :"app_schema".attendance TO :"runtime_role";
GRANT SELECT (id, attendance_id, event_type, object_key, mime, byte_size, sha256),
    INSERT (attendance_id, event_type, object_key, mime, byte_size, sha256)
    ON TABLE :"app_schema".attendance_evidence TO :"runtime_role";
GRANT SELECT (id, user_id, operation, request_key, request_digest, result_reference, expires_at),
    INSERT (user_id, operation, request_key, request_digest, result_reference, expires_at)
    ON TABLE :"app_schema".idempotency_keys TO :"runtime_role";
GRANT SELECT (employee_id, business_date, leave_request_id) ON TABLE :"app_schema".leave_days TO :"runtime_role";
GRANT SELECT (id, employee_id, category, start_date, end_date, status, decided_at, revoked_at, revoked_workdays)
    ON TABLE :"app_schema".leave_requests TO :"runtime_role";
GRANT EXECUTE ON FUNCTION :"app_schema".apply_leave_change(bigint,bigint,text,bigint,text,date,date,text),
    :"app_schema".read_leave_notes(bigint,bigint,bigint) TO :"runtime_role";
GRANT SELECT (id, weekday, start_time, end_time, grace_minutes, effective_from, effective_to),
    INSERT (weekday, start_time, end_time, grace_minutes, effective_from, effective_to), UPDATE (effective_to)
    ON TABLE :"app_schema".work_schedules TO :"runtime_role";
GRANT SELECT (id, business_date, label), INSERT (business_date, label), UPDATE (label)
    ON TABLE :"app_schema".holidays TO :"runtime_role";
