BEGIN;

ALTER TABLE "auth_sessions" ADD COLUMN "mfa_verified_at" TIMESTAMPTZ(6);

CREATE TABLE "admin_mfa" (
    "user_id" BIGINT PRIMARY KEY REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "encrypted_secret" TEXT,
    "last_used_step" BIGINT CHECK ("last_used_step" >= 0),
    "grant_digest" TEXT CHECK ("grant_digest" ~ '^[a-f0-9]{64}$'),
    "grant_expires_at" TIMESTAMPTZ(6),
    CONSTRAINT "admin_mfa_secret_step_check" CHECK (("encrypted_secret" IS NULL) = ("last_used_step" IS NULL)),
    CONSTRAINT "admin_mfa_grant_check" CHECK (("grant_digest" IS NULL) = ("grant_expires_at" IS NULL))
);

CREATE TABLE "auth_mfa_challenges" (
    "token_digest" TEXT PRIMARY KEY CHECK ("token_digest" ~ '^[a-f0-9]{64}$'),
    "user_id" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "predecessor" TEXT CHECK ("predecessor" ~ '^[a-f0-9]{64}$'),
    "encrypted_setup" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "attempts" INTEGER NOT NULL DEFAULT 0 CHECK ("attempts" BETWEEN 0 AND 5)
);
CREATE INDEX "auth_mfa_challenges_user_id_idx" ON "auth_mfa_challenges" ("user_id");
CREATE INDEX "auth_mfa_challenges_expires_at_idx" ON "auth_mfa_challenges" ("expires_at");

CREATE TABLE "auth_recovery_codes" (
    "user_id" BIGINT NOT NULL REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "code_digest" TEXT NOT NULL CHECK ("code_digest" ~ '^[a-f0-9]{64}$'),
    "used_at" TIMESTAMPTZ(6),
    PRIMARY KEY ("user_id", "code_digest")
);

CREATE FUNCTION "invalidate_changed_user_mfa_challenges"() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    EXECUTE format(
        'UPDATE %I.auth_mfa_challenges SET consumed_at = clock_timestamp(), encrypted_setup = NULL
         WHERE user_id = $1 AND consumed_at IS NULL',
        TG_TABLE_SCHEMA
    ) USING NEW.id;
    EXECUTE format(
        'UPDATE %I.admin_mfa SET grant_digest = NULL, grant_expires_at = NULL
         WHERE user_id = $1 AND grant_digest IS NOT NULL',
        TG_TABLE_SCHEMA
    ) USING NEW.id;
    RETURN NULL;
END;
$$;

CREATE TRIGGER "users_invalidate_mfa_challenges"
AFTER UPDATE OF "active", "role", "password_hash" ON "users"
FOR EACH ROW WHEN (
    OLD.active IS DISTINCT FROM NEW.active OR OLD.role IS DISTINCT FROM NEW.role
    OR OLD.password_hash IS DISTINCT FROM NEW.password_hash
)
EXECUTE FUNCTION "invalidate_changed_user_mfa_challenges"();

COMMIT;
