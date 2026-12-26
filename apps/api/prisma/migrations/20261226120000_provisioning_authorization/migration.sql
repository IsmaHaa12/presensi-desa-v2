BEGIN;

CREATE FUNCTION provision_employee_account(
    actor_id bigint, session_key bigint, employee_id bigint, expected_version integer,
    login_name text, digest text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
    worker employees%ROWTYPE;
    account_id bigint;
BEGIN
    SELECT * INTO worker FROM employees WHERE id = employee_id FOR NO KEY UPDATE;

    PERFORM 1 FROM users WHERE id = actor_id AND active AND role = 'admin' FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN 'unauthorized'; END IF;
    PERFORM 1 FROM auth_sessions
        WHERE id = session_key AND user_id = actor_id AND revoked_at IS NULL
          AND mfa_verified_at IS NOT NULL FOR NO KEY UPDATE;
    IF NOT FOUND OR NOT EXISTS (
        SELECT 1 FROM auth_sessions WHERE id = session_key
          AND idle_expires_at > clock_timestamp() AND absolute_expires_at > clock_timestamp()
    ) OR NOT EXISTS (
        SELECT 1 FROM admin_mfa WHERE user_id = actor_id AND encrypted_secret IS NOT NULL
    ) THEN RETURN 'unauthorized'; END IF;

    IF worker.id IS NULL THEN RETURN 'missing'; END IF;
    IF worker.version IS DISTINCT FROM expected_version THEN RETURN 'changed'; END IF;
    IF NOT worker.active OR worker.user_id IS NOT NULL THEN RETURN 'unavailable'; END IF;
    IF login_name IS NULL OR digest IS NULL OR login_name !~ '^synthetic-[a-z0-9][a-z0-9._-]{0,47}$'
       OR digest !~ '^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$' THEN
        RETURN 'invalid_credentials';
    END IF;

    INSERT INTO users (username, password_hash, role, active, updated_at)
    VALUES (login_name, digest, 'employee', TRUE, clock_timestamp())
    ON CONFLICT (username) DO NOTHING RETURNING id INTO account_id;
    IF account_id IS NULL THEN RETURN 'duplicate_username'; END IF;

    UPDATE employees SET user_id = account_id WHERE id = worker.id;
    INSERT INTO audit_events(actor_user_id, action, target_type, target_id)
    VALUES (actor_id, 'employee.account_provisioned', 'employee', worker.id::text);
    RETURN 'provisioned';
END;
$$;

-- Retire the legacy contract even for an owner or an overlooked inherited ACL.
CREATE OR REPLACE FUNCTION provision_employee_account(employee_id bigint, expected_version integer, login_name text, digest text)
RETURNS text LANGUAGE plpgsql STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RAISE EXCEPTION 'Legacy provisioning is retired.' USING ERRCODE = 'insufficient_privilege';
END;
$$;

DO $$
DECLARE
    legacy regprocedure := format('%I.provision_employee_account(bigint,integer,text,text)', current_schema())::regprocedure;
    grantee_name name;
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.provision_employee_account(bigint,bigint,bigint,integer,text,text)
         SET search_path = pg_catalog, %I, pg_temp', current_schema(), current_schema()
    );
    FOR grantee_name IN
        SELECT DISTINCT r.rolname FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(p.proacl) acl JOIN pg_roles r ON r.oid = acl.grantee
        WHERE p.oid = legacy AND acl.grantee <> p.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I CASCADE', legacy, grantee_name);
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION provision_employee_account(bigint,integer,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION provision_employee_account(bigint,bigint,bigint,integer,text,text) FROM PUBLIC;

COMMIT;
