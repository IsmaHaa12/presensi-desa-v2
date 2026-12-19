BEGIN;
ALTER TYPE leave_status ADD VALUE 'cancelled';
ALTER TABLE leave_requests
    ADD COLUMN decision_reason text,
    ADD COLUMN revoked_at timestamptz(6),
    ADD COLUMN revoked_workdays date[] NOT NULL DEFAULT ARRAY[]::date[],
    ADD CONSTRAINT leave_decision_reason_length CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
    ADD CONSTRAINT leave_approved_period_excl EXCLUDE USING gist (
        (int8range(employee_id, employee_id, '[]')) WITH &&,
        (daterange(start_date, end_date, '[]')) WITH &&
    ) WHERE (status = 'approved');

CREATE FUNCTION apply_leave_change(actor_id bigint, session_key bigint, operation text, request_id bigint,
    kind text, first_day date, last_day date, note text)
RETURNS TABLE(outcome text, result_id bigint) LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    worker employees%ROWTYPE;
    item leave_requests%ROWTYPE;
    actor_role text;
    work_days date[];
    event_name text;
BEGIN
    IF operation IS NULL OR operation NOT IN ('create','cancel','approve','reject','revoke') THEN
        RETURN QUERY SELECT 'invalid', NULL::bigint; RETURN;
    END IF;
    -- Attendance and leave always take this employee lock before any account or session lock.
    IF operation = 'create' THEN
        SELECT * INTO worker FROM employees WHERE user_id = actor_id FOR NO KEY UPDATE;
    ELSE
        SELECT e.* INTO worker FROM employees e JOIN leave_requests r ON r.employee_id = e.id
        WHERE r.id = request_id AND (operation <> 'cancel' OR e.user_id = actor_id) FOR NO KEY UPDATE OF e;
    END IF;
    IF NOT FOUND THEN RETURN QUERY SELECT 'missing', NULL::bigint; RETURN; END IF;
    SELECT role::text INTO actor_role FROM users WHERE id = actor_id AND active FOR NO KEY UPDATE;
    IF NOT FOUND OR actor_role <> (CASE WHEN operation IN ('create','cancel') THEN 'employee' ELSE 'admin' END) THEN
        RETURN QUERY SELECT 'forbidden', NULL::bigint; RETURN;
    END IF;
    PERFORM 1 FROM auth_sessions s WHERE s.id = session_key AND s.user_id = actor_id AND s.revoked_at IS NULL
      AND s.idle_expires_at > clock_timestamp() AND s.absolute_expires_at > clock_timestamp()
      AND (actor_role <> 'admin' OR (s.mfa_verified_at IS NOT NULL AND EXISTS (
          SELECT FROM admin_mfa m WHERE m.user_id = actor_id AND m.encrypted_secret IS NOT NULL))) FOR NO KEY UPDATE;
    IF NOT FOUND OR (actor_role = 'admin' AND worker.user_id = actor_id)
       OR (NOT worker.active AND operation IN ('create','cancel','approve')) THEN
        RETURN QUERY SELECT 'forbidden', NULL::bigint; RETURN;
    END IF;
    IF operation IN ('create','reject','revoke') AND
       (note IS NULL OR length(btrim(note)) NOT BETWEEN 1 AND 500 OR note ~ '[[:cntrl:]]') THEN
        RETURN QUERY SELECT 'invalid', NULL::bigint; RETURN;
    END IF;

    IF operation = 'create' THEN
        IF kind IS NULL OR kind NOT IN ('izin','sakit','cuti','dinas_luar') OR first_day IS NULL OR last_day IS NULL
           OR last_day - first_day NOT BETWEEN 0 AND 365 THEN
            RETURN QUERY SELECT 'invalid', NULL::bigint; RETURN;
        END IF;
        INSERT INTO leave_requests(employee_id, category, start_date, end_date, reason)
        VALUES (worker.id, kind, first_day, last_day, btrim(note)) RETURNING id INTO request_id;
        event_name := 'leave.created';
    ELSE
        SELECT * INTO STRICT item FROM leave_requests WHERE id = request_id FOR UPDATE;
        IF (operation = 'revoke' AND item.status <> 'approved')
           OR (operation <> 'revoke' AND item.status <> 'pending') THEN
            RETURN QUERY SELECT 'changed', NULL::bigint; RETURN;
        END IF;
        IF operation = 'approve' THEN
            IF EXISTS (SELECT FROM leave_requests WHERE employee_id = worker.id AND status = 'approved'
                AND start_date <= item.end_date AND end_date >= item.start_date) THEN
                RETURN QUERY SELECT 'overlap', NULL::bigint; RETURN;
            END IF;
            IF EXISTS (SELECT FROM attendance WHERE employee_id = worker.id AND business_date BETWEEN item.start_date AND item.end_date) THEN
                RETURN QUERY SELECT 'attendance', NULL::bigint; RETURN;
            END IF;
            IF item.end_date - item.start_date > 365 THEN RETURN QUERY SELECT 'invalid', NULL::bigint; RETURN; END IF;
            SELECT array_agg(day ORDER BY day) INTO work_days FROM (
                SELECT item.start_date + offset_day AS day FROM generate_series(0, item.end_date - item.start_date) offset_day
            ) dates WHERE EXISTS (SELECT FROM work_schedules w WHERE w.weekday = extract(isodow FROM day)
                AND w.effective_from <= day AND (w.effective_to IS NULL OR w.effective_to >= day))
                AND NOT EXISTS (SELECT FROM holidays h WHERE h.business_date = day);
            IF work_days IS NULL THEN RETURN QUERY SELECT 'schedule', NULL::bigint; RETURN; END IF;
            UPDATE leave_requests SET status = 'approved', decided_by = actor_id, decided_at = clock_timestamp() WHERE id = request_id;
            INSERT INTO leave_days(leave_request_id,employee_id,business_date) SELECT request_id,worker.id,unnest(work_days);
            event_name := 'leave.approved';
        ELSIF operation = 'revoke' THEN
            WITH removed AS (DELETE FROM leave_days WHERE leave_request_id = request_id RETURNING business_date)
            SELECT array_agg(business_date ORDER BY business_date) INTO work_days FROM removed;
            UPDATE leave_requests SET status = 'cancelled', decision_reason = btrim(note), revoked_at = clock_timestamp(),
                revoked_workdays = coalesce(work_days, ARRAY[]::date[])
            WHERE id = request_id;
            event_name := 'leave.revoked';
        ELSIF operation = 'reject' THEN
            UPDATE leave_requests SET status = 'rejected', decided_by = actor_id, decided_at = clock_timestamp(),
                decision_reason = btrim(note) WHERE id = request_id;
            event_name := 'leave.rejected';
        ELSE
            UPDATE leave_requests SET status = 'cancelled', decided_by = actor_id, decided_at = clock_timestamp() WHERE id = request_id;
            event_name := 'leave.cancelled';
        END IF;
    END IF;
    INSERT INTO audit_events(actor_user_id, action, target_type, target_id)
    VALUES (actor_id, event_name, 'leave_request', request_id::text);
    RETURN QUERY SELECT 'ok', request_id;
END;
$$;

CREATE FUNCTION read_leave_notes(actor_id bigint, session_key bigint, request_id bigint)
RETURNS TABLE(reason text, decision_reason text) LANGUAGE sql STABLE SECURITY DEFINER AS $$
    SELECT r.reason,r.decision_reason FROM leave_requests r JOIN employees e ON e.id = r.employee_id
    JOIN users u ON u.id = actor_id AND u.active
    JOIN auth_sessions s ON s.user_id = u.id AND s.id = session_key AND s.revoked_at IS NULL
      AND s.idle_expires_at > statement_timestamp() AND s.absolute_expires_at > statement_timestamp()
    WHERE r.id = request_id AND ((u.role = 'employee' AND e.active AND e.user_id = actor_id)
      OR (u.role = 'admin' AND s.mfa_verified_at IS NOT NULL AND EXISTS (
        SELECT FROM admin_mfa m WHERE m.user_id = actor_id AND m.encrypted_secret IS NOT NULL)));
$$;
DO $$
DECLARE routine text;
BEGIN
    FOREACH routine IN ARRAY ARRAY['apply_leave_change(bigint,bigint,text,bigint,text,date,date,text)',
                                   'read_leave_notes(bigint,bigint,bigint)'] LOOP
        EXECUTE format('ALTER FUNCTION %I.%s SET search_path = pg_catalog, %I, pg_temp', current_schema(), routine, current_schema());
        EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC', current_schema(), routine);
    END LOOP;
END;
$$;
COMMIT;
