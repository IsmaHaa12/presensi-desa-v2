#!/usr/bin/env bash
set -euo pipefail

if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_OS:-} != Linux || ! ${GITHUB_RUN_ID:-} =~ ^[0-9]+$ ]]; then
  echo "This script is for the disposable Linux GitHub Actions database." >&2
  exit 1
fi

container="sipdes-ci-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:?}"
restore_container="$container-restore"
label=org.sipdes.foundation-ci

verify_container() {
  [[ $(docker inspect --format "{{ index .Config.Labels \"$label\" }}" "$container") == "$GITHUB_RUN_ID" ]]
}

owner_sql() {
  docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U sipdes "$@"
}

setup_roles() {
  docker exec -i "$1" psql -X -v ON_ERROR_STOP=1 -U sipdes -d sipdes <<'SQL'
CREATE ROLE sipdes_owner NOLOGIN;
CREATE ROLE sipdes_migrator LOGIN NOINHERIT;
CREATE ROLE sipdes_runtime LOGIN NOINHERIT;
CREATE ROLE sipdes_backup LOGIN NOINHERIT;
CREATE ROLE sipdes_restore LOGIN NOINHERIT;
GRANT sipdes_owner TO sipdes_migrator, sipdes_restore WITH INHERIT FALSE, SET TRUE;
ALTER DATABASE sipdes OWNER TO sipdes_owner;
ALTER SCHEMA public OWNER TO sipdes_owner;
REVOKE ALL ON DATABASE sipdes FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE sipdes TO sipdes_migrator, sipdes_backup, sipdes_restore;
GRANT USAGE ON SCHEMA public TO sipdes_backup;
SQL
}

restore_cleanup() {
  if [[ $(docker inspect --format "{{ index .Config.Labels \"$label\" }}" "$restore_container" 2>/dev/null) == "$GITHUB_RUN_ID" ]]; then
    docker stop "$restore_container" > /dev/null
  fi
}

runtime_sql() {
  docker exec -i -e PGPASSWORD="$runtime_password" "$container" \
    psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U sipdes_runtime -d sipdes "$@"
}

denied() {
  local output
  if output=$(runtime_sql -v VERBOSITY=verbose -c "$1" 2>&1) || [[ $output != *42501* ]]; then
    printf 'Expected insufficient privilege for %s\n' "$1" >&2
    return 1
  fi
  printf 'Denied (SQLSTATE 42501): %s\n' "$1"
}

history() {
  owner_sql -d "$1" -Atc \
    "SELECT checksum || '  ' || migration_name FROM public._prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name"
}

migration_diff() {
  pnpm --filter @sipdes/api exec prisma migrate diff \
    --from-config-datasource --to-schema prisma/schema.prisma --exit-code
}

case ${1:-} in
  start)
    POSTGRES_PASSWORD=$(openssl rand -hex 24)
    export POSTGRES_PASSWORD
    printf '::add-mask::%s\n' "$POSTGRES_PASSWORD"
    docker run --detach --rm --name "$container" --label "$label=$GITHUB_RUN_ID" \
      --platform linux/amd64 --publish 127.0.0.1:55432:5432 \
      --user 70:70 --cap-drop ALL --security-opt no-new-privileges \
      --tmpfs /var/lib/postgresql/data:rw,size=512m,uid=70,gid=70,mode=0700 \
      -e POSTGRES_USER=sipdes -e POSTGRES_DB=sipdes -e POSTGRES_PASSWORD "${POSTGRES_IMAGE:?}"

    for attempt in {1..30}; do
      if docker exec "$container" pg_isready -q -h 127.0.0.1 -U sipdes -d sipdes; then
        [[ $(docker exec "$container" id -u) == 70 ]]
        [[ -z $(docker exec "$container" find /docker-entrypoint-initdb.d -mindepth 1 -print -quit) ]]
        echo "PostgreSQL starts as UID 70 with all capabilities dropped and no external init scripts."
        docker exec "$container" postgres --version
        setup_roles "$container"
        migration_password=$(openssl rand -hex 24)
        printf '::add-mask::%s\n' "$migration_password"
        printf "ALTER ROLE sipdes_migrator PASSWORD '%s';\n" "$migration_password" | owner_sql -d sipdes >/dev/null
        url="postgresql://sipdes:$POSTGRES_PASSWORD@127.0.0.1:55432/sipdes?schema=public"
        migration_url="postgresql://sipdes_migrator:$migration_password@127.0.0.1:55432/sipdes?schema=public&options=-c%20role%3Dsipdes_owner"
        printf '::add-mask::%s\n' "$url"
        printf '::add-mask::%s\n' "$migration_url"
        printf 'DATABASE_URL=%s\nMIGRATION_DATABASE_URL=%s\n' "$url" "$migration_url" >> "$GITHUB_ENV"
        exit 0
      fi
      sleep 2
    done
    echo "Disposable PostgreSQL failed readiness" >&2
    exit 1
    ;;
  migrate)
    verify_container
    [[ $(owner_sql -d sipdes -Atc "SELECT to_regclass('public.users') IS NULL") == t ]]
    pnpm db:deploy
    pnpm db:deploy
    pnpm db:migrate:status
    migration_diff
    history sipdes > "$RUNNER_TEMP/migration-history.txt"
    for migration in apps/api/prisma/migrations/*/migration.sql; do
      checksum=$(sha256sum "$migration")
      printf '%s  %s\n' "${checksum%% *}" "$(basename "$(dirname "$migration")")"
    done | diff -u - "$RUNNER_TEMP/migration-history.txt"
    cat "$RUNNER_TEMP/migration-history.txt"
    [[ $(owner_sql -d sipdes -Atc \
      "SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL") == 0 ]]
    # Rehearse upgrading a populated baseline separately from the Prisma replay.
    docker exec "$container" createdb -U sipdes -T template0 sipdes_upgrade
    for migration in apps/api/prisma/migrations/*/migration.sql; do
      if [[ $migration == */20261221010000_historical_employment/* ]]; then break; fi
      owner_sql -d sipdes_upgrade < "$migration" > /dev/null
    done
    owner_sql -d sipdes_upgrade -c "INSERT INTO employees(employee_code, name, position, active)
      VALUES ('SIM-LEGACY-A','Simulasi Aktif','Simulasi',true), ('SIM-LEGACY-I','Simulasi Nonaktif','Simulasi',false)"
    owner_sql -d sipdes_upgrade < "$migration" > /dev/null
    [[ $(owner_sql -d sipdes_upgrade -Atc "SELECT count(*) FROM employee_employment_intervals") == 0 ]]
    [[ $(owner_sql -d sipdes_upgrade -Atc "SELECT count(*) FROM employees
      WHERE (employee_code='SIM-LEGACY-A' AND active) OR (employee_code='SIM-LEGACY-I' AND NOT active)") == 2 ]]
    echo "Populated baseline upgrade preserved both statuses and created no legacy intervals."
    owner_sql -d sipdes_upgrade -c 'GRANT EXECUTE ON FUNCTION public.provision_employee_account(bigint,integer,text,text) TO sipdes_runtime'
    owner_sql -d sipdes_upgrade < apps/api/prisma/migrations/20261226120000_provisioning_authorization/migration.sql > /dev/null
    [[ $(owner_sql -d sipdes_upgrade -Atc "SELECT NOT has_function_privilege(
      'sipdes_runtime', 'public.provision_employee_account(bigint,integer,text,text)', 'EXECUTE')") == t ]]
    [[ $(owner_sql -d sipdes_upgrade -Atc "SELECT count(*) FROM employees WHERE employee_code IN ('SIM-LEGACY-A','SIM-LEGACY-I')") == 2 ]]
    echo 'Populated seven-migration baseline upgraded and its existing runtime grant was revoked.'
    ;;
  grants)
    verify_container
    runtime_password=$(openssl rand -hex 24)
    printf '::add-mask::%s\n' "$runtime_password"
    printf "ALTER ROLE sipdes_runtime PASSWORD '%s';\n" "$runtime_password" | owner_sql -d sipdes >/dev/null
    docker exec "$container" mkdir -p /tmp/sipdes-grants
    docker cp apps/api/prisma/deployment-grants.sql "$container:/tmp/sipdes-grants/"
    docker cp apps/api/prisma/runtime-grants.sql "$container:/tmp/sipdes-grants/"
    owner_sql -d sipdes -c 'SET ROLE sipdes_owner' \
      -v app_schema=public -v runtime_role=sipdes_runtime -f /tmp/sipdes-grants/deployment-grants.sql
    [[ $(runtime_sql -Atc 'SELECT current_user') == sipdes_runtime ]]
    runtime_sql -c 'SELECT id FROM public.users FOR NO KEY UPDATE'
    runtime_sql -c 'SELECT id, employee_code, name, version FROM public.employees'
    runtime_sql -c 'SELECT employee_id, business_date FROM public.leave_days'
    runtime_sql -c 'SELECT employee_id, employed, effective_from, effective_to FROM public.employee_employment_intervals'
    [[ $(runtime_sql -Atc "SELECT outcome FROM public.apply_employment_change(
      0,0,NULL,NULL,true,'SIM-DENIED','Simulasi','Simulasi')") == unauthorized ]]
    [[ $(owner_sql -d sipdes -Atc "SELECT count(*) FROM pg_proc p, LATERAL aclexplode(p.proacl) a
      WHERE p.oid='public.apply_employment_change(bigint,bigint,bigint,integer,boolean,text,text,text)'::regprocedure
      AND a.grantee=0 AND a.privilege_type='EXECUTE'") == 0 ]]
    denied 'CREATE TABLE public.runtime_ddl_probe (id int)'
    denied 'CREATE TEMP TABLE runtime_temp_probe (id int)'
    denied 'UPDATE public.users SET password_hash = NULL'
    denied 'UPDATE public.users SET active = false'
    denied 'SELECT * FROM public.employees'
    denied 'UPDATE public.employees SET user_id = NULL'
    denied 'UPDATE public.employees SET version = 1'
    denied 'UPDATE public.employees SET active = false'
    denied "INSERT INTO public.employees(employee_code, name, position) VALUES ('SIM-DENIED','Simulasi','Simulasi')"
    denied 'INSERT INTO public.employee_employment_intervals DEFAULT VALUES'
    denied 'UPDATE public.employee_employment_intervals SET employed = false'
    denied 'DELETE FROM public.employee_employment_intervals'
    denied 'SELECT opened_event_id FROM public.employee_employment_intervals'
    denied 'DELETE FROM public.employees'
    denied 'UPDATE public.attendance SET check_in_at = now()'
    denied 'DELETE FROM public.attendance_evidence'
    denied 'UPDATE public.qr_challenges SET token_digest = NULL'
    denied 'SELECT reason FROM public.leave_requests'
    denied 'SELECT decision_reason FROM public.leave_requests'
    denied "UPDATE public.leave_requests SET status = 'approved'"
    denied 'DELETE FROM public.leave_requests'
    denied 'DELETE FROM public.leave_days'
    denied 'INSERT INTO public.leave_days DEFAULT VALUES'
    denied 'SELECT * FROM public._prisma_migrations'
    denied 'SELECT metadata FROM public.audit_events'
    denied 'DELETE FROM public.audit_events'
    denied 'UPDATE public.audit_events SET metadata = NULL'
    denied 'TRUNCATE public.audit_events'
    denied 'SET ROLE sipdes_owner'
    denied 'SET ROLE sipdes'
    denied "SELECT public.provision_employee_account(0::bigint, 1, 'synthetic-denied', 'fixture')"
    [[ $(runtime_sql -Atc "SELECT public.provision_employee_account(0::bigint,0::bigint,0::bigint,1,'synthetic-denied','fixture')") == unauthorized ]]
    owner_sql -d sipdes -c 'SET ROLE sipdes_owner;
      CREATE TABLE public.runtime_future_table(id int);
      CREATE SEQUENCE public.runtime_future_sequence;
      CREATE FUNCTION public.runtime_future_function() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$'
    denied 'SELECT * FROM public.runtime_future_table'
    denied "SELECT nextval('public.runtime_future_sequence')"
    denied 'SELECT public.runtime_future_function()'
    owner_sql -d sipdes -c 'DROP TABLE public.runtime_future_table; DROP SEQUENCE public.runtime_future_sequence; DROP FUNCTION public.runtime_future_function()'
    url="postgresql://sipdes_runtime:$runtime_password@127.0.0.1:55432/sipdes?schema=public"
    printf '::add-mask::%s\n' "$url"
    printf 'CI_RUNTIME_DATABASE_URL=%s\n' "$url" >> "$GITHUB_ENV"
    ;;
  restore)
    verify_container
    umask 077
    scratch=$(mktemp -d "$RUNNER_TEMP/sipdes-restore.XXXXXXXX")
    trap 'restore_cleanup; rm -f "$scratch/backup.dump" "$scratch/source.sql" "$scratch/restored.sql"; rmdir "$scratch"' EXIT
    [[ $(owner_sql -d sipdes -Atc \
      "SELECT count(*) FROM public.users WHERE username = 'synthetic-ci-restore' AND role = 'employee'") == 1 ]]
    [[ $(owner_sql -d sipdes -Atc \
      "SELECT count(*) FROM public.audit_events WHERE action IN ('auth.login_succeeded', 'auth.logout')") == 2 ]]
    owner_sql -d sipdes -c "WITH fixture AS (
      INSERT INTO employees(employee_code, name, position) VALUES ('SIM-RESTORE-HISTORY','Simulasi','Simulasi') RETURNING id
    ), event AS (
      INSERT INTO audit_events(action,target_type,target_id) SELECT 'fixture.employment','employee',id::text FROM fixture
      RETURNING id,target_id
    ) INSERT INTO employee_employment_intervals(employee_id,employed,effective_from,opened_event_id)
      SELECT target_id::bigint,true,'2024-02-29T01:00:00Z',id FROM event"
    owner_sql -d sipdes -c 'SET ROLE sipdes_owner;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO sipdes_backup;
      GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sipdes_backup'
    docker exec "$container" pg_dump -U sipdes_backup --format=custom sipdes > "$scratch/backup.dump"
    if docker exec "$container" psql -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -U sipdes_backup -d sipdes \
      -c 'DELETE FROM public.audit_events WHERE false' > "$scratch/source.sql" 2>&1 ||
      ! grep -q 42501 "$scratch/source.sql"; then
      echo 'Expected backup login write denial.' >&2
      exit 1
    fi
    POSTGRES_PASSWORD=$(openssl rand -hex 24)
    export POSTGRES_PASSWORD
    printf '::add-mask::%s\n' "$POSTGRES_PASSWORD"
    docker run --detach --rm --pull never --name "$restore_container" --label "$label=$GITHUB_RUN_ID" \
      --network none --platform linux/amd64 --user 70:70 --cap-drop ALL --security-opt no-new-privileges \
      --tmpfs /var/lib/postgresql/data:rw,size=512m,uid=70,gid=70,mode=0700 \
      -e POSTGRES_USER=sipdes -e POSTGRES_DB=sipdes -e POSTGRES_PASSWORD "${POSTGRES_IMAGE:?}"
    for attempt in {1..30}; do
      if docker exec "$restore_container" pg_isready -q -h 127.0.0.1 -U sipdes -d sipdes; then break; fi
      sleep 2
    done
    setup_roles "$restore_container"
    docker exec "$restore_container" psql -X -v ON_ERROR_STOP=1 -U sipdes -d sipdes \
      -c 'SET ROLE sipdes_owner; GRANT CONNECT ON DATABASE sipdes TO sipdes_runtime'
    docker exec -i "$restore_container" pg_restore -U sipdes_restore --role=sipdes_owner \
      --exit-on-error --single-transaction -d sipdes < "$scratch/backup.dump"
    restored_sql() {
      docker exec "$restore_container" psql -X -v ON_ERROR_STOP=1 -U sipdes -d sipdes -Atc "$1"
    }
    diff -u "$RUNNER_TEMP/migration-history.txt" <(restored_sql \
      "SELECT checksum || '  ' || migration_name FROM public._prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name")
    [[ $(restored_sql "SELECT count(*) FROM leave_requests WHERE status='pending' AND reason='Simulasi pemulihan'") == 1 ]]
    [[ $(restored_sql "SELECT count(*) FROM audit_events WHERE action='leave.created'") == 1 ]]
    [[ $(restored_sql "SELECT count(*) FROM employee_employment_intervals i
      JOIN employees e ON e.id=i.employee_id WHERE e.employee_code='SIM-RESTORE-HISTORY' AND i.employed") == 1 ]]
    [[ $(restored_sql "SELECT count(*) FROM pg_constraint
      WHERE conrelid='public.employee_employment_intervals'::regclass AND conname='employment_no_overlap' AND contype='x'") == 1 ]]

    # A fixed pg_dump restrict key is used for byte comparison of disposable synthetic dumps.
    docker exec "$container" pg_dump -U sipdes --restrict-key=sipdesCI sipdes > "$scratch/source.sql"
    docker exec "$restore_container" pg_dump -U sipdes --restrict-key=sipdesCI sipdes > "$scratch/restored.sql"
    cmp --silent "$scratch/source.sql" "$scratch/restored.sql"
    role_inventory="SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls
      FROM pg_roles WHERE rolname LIKE 'sipdes%' ORDER BY rolname"
    membership_inventory="SELECT member::regrole::text, roleid::regrole::text, admin_option, inherit_option, set_option
      FROM pg_auth_members WHERE member::regrole::text LIKE 'sipdes%' ORDER BY 1, 2"
    database_acl="SELECT datdba::regrole::text, datacl::text FROM pg_database WHERE datname = current_database()"
    diff -u <(owner_sql -d sipdes -Atc "$role_inventory") <(restored_sql "$role_inventory")
    diff -u <(owner_sql -d sipdes -Atc "$membership_inventory") <(restored_sql "$membership_inventory")
    diff -u <(owner_sql -d sipdes -Atc "$database_acl") <(restored_sql "$database_acl")
    docker exec "$restore_container" psql -X -v ON_ERROR_STOP=1 -U sipdes_runtime -d sipdes \
      -c 'SELECT id, employee_code FROM public.employees LIMIT 0'
    echo 'Independent network-isolated cluster role, membership, object ACL and data comparison passed.'
    printf 'Backup bytes: %s\nRestored schema and data fingerprint: %s\n' \
      "$(wc -c < "$scratch/backup.dump")" "$(sha256sum < "$scratch/restored.sql")"
    ;;
  stop)
    restore_cleanup
    if verify_container 2>/dev/null; then docker stop "$container"; fi
    ;;
  *)
    echo "Usage: bash scripts/ci-database.sh {start|migrate|grants|restore|stop}" >&2
    exit 2
    ;;
esac
