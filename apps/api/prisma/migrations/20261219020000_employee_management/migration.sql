BEGIN;

ALTER TABLE "employees"
    ADD COLUMN "employee_code" TEXT,
    ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
    ALTER COLUMN "user_id" DROP NOT NULL;

UPDATE "employees" SET "employee_code" = 'EMP-' || "id"::text;
ALTER TABLE "employees"
    ALTER COLUMN "employee_code" SET NOT NULL,
    ALTER COLUMN "employee_code" SET DEFAULT ('EMP-' || upper(replace(gen_random_uuid()::text, '-', ''))),
    ADD CONSTRAINT "employees_code_format_check" CHECK ("employee_code" ~ '^[A-Z0-9][A-Z0-9-]{2,39}$'),
    ADD CONSTRAINT "employees_version_check" CHECK ("version" > 0);

CREATE UNIQUE INDEX "employees_employee_code_key" ON "employees" ("employee_code");
CREATE INDEX "employees_active_id_idx" ON "employees" ("active", "id");

-- An employment status change can only change a linked employee account.
CREATE FUNCTION "track_employee_change"() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    changed INTEGER;
BEGIN
    NEW.version := OLD.version + 1;
    NEW.updated_at := clock_timestamp();

    IF NEW.active IS DISTINCT FROM OLD.active AND NEW.user_id IS NOT NULL THEN
        EXECUTE format(
            'UPDATE %I.users SET active = $1, updated_at = clock_timestamp()
             WHERE id = $2 AND role::text = ''employee''',
            TG_TABLE_SCHEMA
        ) USING NEW.active, NEW.user_id;
        GET DIAGNOSTICS changed = ROW_COUNT;
        IF changed <> 1 THEN
            RAISE EXCEPTION 'Linked account is not an employee account.' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "track_employee_change"() FROM PUBLIC;
CREATE TRIGGER "employees_track_change" BEFORE UPDATE ON "employees"
FOR EACH ROW EXECUTE FUNCTION "track_employee_change"();

-- The runtime can provision a new employee account without direct users INSERT or employee user_id UPDATE grants.
CREATE FUNCTION "provision_employee_account"(employee_id BIGINT, expected_version INTEGER, login_name TEXT, digest TEXT)
RETURNS TEXT LANGUAGE plpgsql STRICT SECURITY DEFINER AS $$
DECLARE
    account_id BIGINT;
BEGIN
    IF login_name !~ '^synthetic-[a-z0-9][a-z0-9._-]{0,47}$'
       OR digest !~ '^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$' THEN
        RETURN 'invalid_credentials';
    END IF;

    PERFORM 1 FROM employees
    WHERE id = employee_id AND version = expected_version AND active AND user_id IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 'unavailable';
    END IF;

    INSERT INTO users (username, password_hash, role, active, updated_at)
    VALUES (login_name, digest, 'employee', TRUE, clock_timestamp())
    ON CONFLICT (username) DO NOTHING
    RETURNING id INTO account_id;
    IF NOT FOUND THEN
        RETURN 'duplicate_username';
    END IF;

    UPDATE employees SET user_id = account_id WHERE id = employee_id;
    RETURN 'provisioned';
END;
$$;

-- Prisma deploys into both the application schema and isolated test schemas.
DO $$
BEGIN
    EXECUTE format(
        'ALTER FUNCTION %I.provision_employee_account(bigint, integer, text, text) SET search_path = pg_catalog, %I, pg_temp',
        current_schema(), current_schema()
    );
END;
$$;
REVOKE ALL ON FUNCTION "provision_employee_account"(BIGINT, INTEGER, TEXT, TEXT) FROM PUBLIC;

COMMIT;
