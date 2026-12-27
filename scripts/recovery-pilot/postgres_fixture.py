"""Exercise the real migrated table in a dedicated clone on the existing CI tmpfs."""
import json
import os
import re
import secrets
from hashlib import sha256
from bounded import capture

from pilot import Rejected, require, validate

PGDATA = '/var/lib/postgresql/data'
SOCKET = '/var/run/postgresql'
PORT = '5432'


def socket_sql(command, container, role, database, statement):
    # Deliberate disposable poison values on every CI call prove env -i clears
    # both network redirection and port overrides inside the container.
    try:
        return command(['exec', '-i', '-e', 'PGHOSTADDR=127.0.0.1', '-e', 'PGPORT=1', container,
                    'env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'LC_ALL=C',
                    'timeout', '-s', 'KILL', '15', 'psql', '-XqAt', '-w',
                    '-v', 'ON_ERROR_STOP=1', '-h', SOCKET, '-p', PORT, '-U', role, '-d', database], statement)
    except Rejected:
        raise Rejected('Disposable socket SQL rejected.') from None


def endpoint_guard(identity, pid, start, mount, database):
    require(all(re.fullmatch(r'[0-9]+', part) for part in (identity, pid, start))
            and re.fullmatch(r'sipdes|r3b_[a-f0-9]{24}', database), 'Invalid disposable identity.')
    return f"""
      SET statement_timeout='5s';
      SET lock_timeout='2s';
      SET search_path=pg_catalog;
      DO $guard$ BEGIN
        IF inet_server_addr() IS NOT NULL OR inet_client_addr() IS NOT NULL
           OR session_user <> 'sipdes' OR current_user <> 'sipdes' OR current_database() <> '{database}'
           OR current_setting('port') <> '{PORT}' OR current_setting('data_directory') <> '{PGDATA}'
           OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM '{identity}'
           OR split_part(pg_read_file('postmaster.pid',0,256), chr(10), 1) IS DISTINCT FROM '{pid}'
           OR split_part(pg_read_file('postmaster.pid',0,256), chr(10), 3) IS DISTINCT FROM '{start}'
           OR NOT EXISTS (SELECT FROM regexp_split_to_table(
                 pg_read_file('/proc/self/mountinfo',0,65536), chr(10)) AS line
                 WHERE sha256(convert_to(line,'UTF8')) = decode('{mount}','hex'))
           OR (SELECT count(*) FROM pg_tablespace WHERE spcname IN ('pg_default','pg_global')
                 AND pg_tablespace_location(oid)='') <> 2
           OR (SELECT count(*) FROM pg_tablespace) <> 2
        THEN RAISE EXCEPTION 'Disposable endpoint rejected'; END IF;
      END $guard$;
    """


def storage_identity(command, container, scratch_mounts=()):
    def inspect(field):
        return json.loads(command(['inspect', '--type=container', '--format', '{{json ' + field + '}}', container]))

    def inside(*args):
        return command(['exec', container, *args])

    mounts = inspect('.Mounts')
    allowed = {PGDATA, *scratch_mounts}
    require(all(m.get('Type') == 'tmpfs' and m.get('Destination') in allowed for m in mounts)
            and len(mounts) <= len(allowed) and not inspect('.HostConfig').get('Mounts')
            and set(inspect('.HostConfig.Tmpfs')) == {PGDATA, *scratch_mounts}, 'Unexpected disposable storage.')
    raw_lines = inside('cat', '/proc/self/mountinfo').splitlines()
    lines = [line.split() for line in raw_lines]
    scratch_paths = {inside('readlink', '-f', path) for path in scratch_mounts}
    for line in lines:
        path = line[4]
        require(path in ('/', PGDATA, '/etc/hosts', '/etc/hostname', '/etc/resolv.conf', *scratch_paths)
                or path.split('/')[1] in ('proc', 'dev', 'sys'), 'Unexpected runtime mount.')
    data_mounts = [line for line in lines if line[4] == PGDATA or line[4].startswith(PGDATA + '/')]
    require(len(data_mounts) == 1 and data_mounts[0][4] == PGDATA and data_mounts[0][3] == '/'
            and data_mounts[0][data_mounts[0].index('-') + 1] == 'tmpfs', 'Data mount is not isolated.')
    kind, block, count = inside('stat', '-f', '-c', '%T %S %b', PGDATA).split()
    require(kind == 'tmpfs' and 0 < int(block) * int(count) <= 512 * 1024**2, 'Unbounded data mount.')
    require(inside('readlink', '-f', PGDATA) == PGDATA
            and inside('readlink', '-f', PGDATA + '/pg_wal') == PGDATA + '/pg_wal',
            'Unexpected effective PostgreSQL directory.')
    require(not inside('find', PGDATA, '-type', 'l', '-print', '-quit'), 'Data directory link rejected.')
    pid, directory, start, port = inside('head', '-n', '4', PGDATA + '/postmaster.pid').splitlines()
    require(pid.isdecimal() and directory == PGDATA and port == PORT, 'Postmaster file rejected.')
    mount = next(line for line in raw_lines if line.split()[4] == PGDATA)
    control = inside('env', '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'LC_ALL=C', 'pg_controldata', PGDATA)
    match = re.search(r'^Database system identifier:\s*([0-9]+)$', control, re.MULTILINE)
    require(match is not None, 'Disposable control identity unavailable.')
    return match[1], pid, start, sha256(mount.encode()).hexdigest()


def guarded_clone(command, container, db):
    identity = storage_identity(command, container)
    _, pid, start, _ = identity
    guard = endpoint_guard(*identity, 'sipdes')
    size = socket_sql(command, container, 'sipdes', 'sipdes', guard + 'SELECT pg_database_size(current_database());')
    require(size.isdecimal() and int(size) <= 32 * 1024**2, 'Disposable clone exceeds budget.')
    require(re.fullmatch(r'r3b_[a-f0-9]{24}', db), 'Invalid disposable clone name.')
    # Live negative on the verified synthetic server only. A deliberately wrong
    # control identity must block both following statements in the same session.
    wrong = endpoint_guard(str(int(identity[0]) + 1), *identity[1:], 'sipdes')
    attempts = (
        (wrong, f'CREATE DATABASE {db} TEMPLATE sipdes;'),
        (wrong, 'CREATE TABLE public.r3b_rejected_seed (id integer);'),
        (guard.replace(f"<> '{PGDATA}'", "<> '/nonexistent-r3b'"),
         'CREATE TABLE public.r3b_rejected_seed (id integer);'),
        (guard.replace("FROM pg_tablespace) <> 2", "FROM pg_tablespace) <> 3"),
         'CREATE TABLE public.r3b_rejected_seed (id integer);'),
        (endpoint_guard(*identity[:3], '0'*64, 'sipdes'),
         'CREATE TABLE public.r3b_rejected_seed (id integer);'),
    )
    for rejected_guard, statement in attempts:
        require(rejected_guard != guard, 'Negative endpoint check is invalid.')
        try:
            socket_sql(command, container, 'sipdes', 'sipdes', rejected_guard + statement)
        except Rejected:
            pass
        else:
            raise Rejected('Wrong endpoint accepted.')
    require(socket_sql(command, container, 'sipdes', 'sipdes', guard +
            f"SELECT NOT EXISTS (SELECT FROM pg_database WHERE datname='{db}')"
            " AND to_regclass('public.r3b_rejected_seed') IS NULL;") == 't', 'Rejected endpoint wrote data.')
    print('Disposable endpoint rejection verified: zero clone or seed writes.')
    # Guard and DDL share one connection. ON_ERROR_STOP prohibits sending the
    # subsequent statement on an unverified endpoint or after disconnection.
    socket_sql(command, container, 'sipdes', 'sipdes', guard + f'CREATE DATABASE {db} TEMPLATE sipdes;')
    return int(size), identity


def postgres_rows(row):
    validate([row])
    run = os.environ.get('GITHUB_RUN_ID', '')
    attempt = os.environ.get('GITHUB_RUN_ATTEMPT', '')
    require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_OS') == 'Linux'
            and re.fullmatch('[0-9]{1,20}', run) and re.fullmatch('[0-9]{1,8}', attempt),
            'Disposable CI identity required.')
    name = f'sipdes-ci-{run}-{attempt}'
    docker = ['docker', '--host', 'unix:///var/run/docker.sock']

    def command(args, stdin=None):
        # Only bounded fixture output is requested. Never emit captured CLI diagnostics.
        try:
            return capture(docker + args, data=(stdin or '').encode(), timeout=30,
                           env={'PATH': os.environ['PATH']}).decode().strip()
        except Rejected:
            if 'pg_controldata' in args:
                raise Rejected('Disposable control read rejected.') from None
            raise

    def inspect(field):
        return command(['inspect', '--type=container', '--format', field, name])

    container = inspect('{{.Id}}')
    require(re.fullmatch('[a-f0-9]{64}', container), 'Disposable container required.')
    # Pin subsequent inspection and execution to the same immutable container ID.
    name = container
    require(inspect('{{index .Config.Labels "org.sipdes.foundation-ci"}}') == run and
            inspect('{{.Config.Image}}') ==
            'docker.io/library/postgres@sha256:a14efa697bb582f59212a4f2005ba9429e8d5d1211c0473420c5355b81413006'
            and '/var/lib/postgresql/data' in json.loads(inspect('{{json .HostConfig.Tmpfs}}'))
            and not json.loads(inspect('{{json .HostConfig.Binds}}') or 'null'),
            'Disposable cluster identity rejected.')
    db = 'r3b_' + secrets.token_hex(12)
    source_size, identity = guarded_clone(command, container, db)

    def sql(role, statement):
        return socket_sql(command, container, role, db, statement)

    # Only program-generated literals previously constrained to hex, numeric and the fixed JPEG key grammar.
    sql('sipdes', endpoint_guard(*identity, db) + f"""
      BEGIN;
      INSERT INTO public.employees(name,position) VALUES ('Synthetic Recovery','Synthetic');
      INSERT INTO public.attendance(employee_id,business_date,check_in_at,status,scheduled_start_at,scheduled_end_at,grace_minutes)
        SELECT id, DATE '2040-01-02',now(),'present',now(),now()+interval '8 hours',0
        FROM public.employees WHERE name='Synthetic Recovery';
      INSERT INTO public.attendance_evidence(attendance_id,event_type,object_key,mime,byte_size,sha256)
        SELECT a.id,'check_in','{row['object_key']}','image/jpeg',{row['byte_size']},'{row['sha256']}'
        FROM public.attendance a JOIN public.employees e ON e.id=a.employee_id WHERE e.name='Synthetic Recovery';
      GRANT CONNECT ON DATABASE {db} TO sipdes_backup;
      GRANT USAGE ON SCHEMA public TO sipdes_backup;
      GRANT SELECT(object_key,mime,byte_size,sha256) ON public.attendance_evidence TO sipdes_backup;
      COMMIT;
    """)
    output = sql('sipdes_backup', """
      BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
      SET LOCAL statement_timeout='2s';
      SELECT CASE WHEN octet_length(object_key)<=64 AND octet_length(mime)<=32
        AND octet_length(sha256)<=64 THEN row_to_json(r)::text ELSE 'null' END
        FROM (SELECT object_key,mime,byte_size,sha256
        FROM public.attendance_evidence ORDER BY object_key LIMIT 33) r;
      COMMIT;
    """)
    rows = [json.loads(line) for line in output.splitlines()]
    require(rows == [row], 'Disposable source parity rejected.')
    print('Disposable template database bytes:', int(source_size))
    # The normal CI stop step disposes of the entire tmpfs, even after a failure.
    return rows
