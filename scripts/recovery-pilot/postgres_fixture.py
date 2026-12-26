"""Exercise the real migrated table in a dedicated clone on the existing CI tmpfs."""
import json
import os
import re
import secrets
from bounded import capture

from pilot import require, validate

PGDATA = '/var/lib/postgresql/data'


def guarded_clone(command, container, db):
    def inspect(field):
        return json.loads(command(['inspect', '--type=container', '--format', '{{json ' + field + '}}', container]))

    def inside(*args):
        return command(['exec', container, *args])

    mounts = inspect('.Mounts')
    require(all(m.get('Type') == 'tmpfs' and m.get('Destination') == PGDATA for m in mounts)
            and len(mounts) <= 1 and not inspect('.HostConfig').get('Mounts')
            and set(inspect('.HostConfig.Tmpfs')) == {PGDATA}, 'Unexpected disposable storage.')
    lines = [line.split() for line in inside('cat', '/proc/self/mountinfo').splitlines()]
    for line in lines:
        path = line[4]
        require(path in ('/', PGDATA, '/etc/hosts', '/etc/hostname', '/etc/resolv.conf')
                or path.split('/')[1] in ('proc', 'dev', 'sys'), 'Unexpected runtime mount.')
    data_mounts = [line for line in lines if line[4] == PGDATA or line[4].startswith(PGDATA + '/')]
    require(len(data_mounts) == 1 and data_mounts[0][4] == PGDATA and data_mounts[0][3] == '/'
            and data_mounts[0][data_mounts[0].index('-') + 1] == 'tmpfs', 'Data mount is not isolated.')
    kind, block, count = inside('stat', '-f', '-c', '%T %S %b', PGDATA).split()
    require(kind == 'tmpfs' and 0 < int(block) * int(count) <= 512 * 1024**2, 'Unbounded data mount.')
    sql = ('psql', '-XqAt', '-h', '/var/run/postgresql', '-U', 'sipdes', '-d', 'sipdes', '-c')
    require(inside(*sql, 'SHOW data_directory') == PGDATA and inside('readlink', '-f', PGDATA) == PGDATA
            and inside('readlink', '-f', PGDATA + '/pg_wal') == PGDATA + '/pg_wal',
            'Unexpected effective PostgreSQL directory.')
    require(not inside('find', PGDATA, '-type', 'l', '-print', '-quit'), 'Data directory link rejected.')
    tablespaces = inside(*sql, "SELECT spcname FROM pg_catalog.pg_tablespace WHERE "
                         "spcname IN ('pg_default','pg_global') AND pg_tablespace_location(oid)='' ORDER BY 1")
    require(tablespaces.splitlines() == ['pg_default', 'pg_global']
            and inside(*sql, 'SELECT count(*) FROM pg_catalog.pg_tablespace') == '2', 'External tablespace rejected.')
    size = inside(*sql, 'SELECT pg_database_size(current_database())')
    require(size.isdecimal() and int(size) <= 32 * 1024**2, 'Disposable clone exceeds budget.')
    inside('createdb', '-h', '/var/run/postgresql', '-U', 'sipdes', '-T', 'sipdes', db)
    return int(size)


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
        return capture(docker + args, data=(stdin or '').encode(), timeout=30,
                       env={'PATH': os.environ['PATH']}).decode().strip()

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
    source_size = guarded_clone(command, container, db)

    def sql(role, statement):
        return command(['exec', '-i', container, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                        '-h', '/var/run/postgresql', '-U', role, '-d', db], statement)

    # Only program-generated literals previously constrained to hex, numeric and the fixed JPEG key grammar.
    sql('sipdes', f"""
      INSERT INTO employees(name,position) VALUES ('Synthetic Recovery','Synthetic');
      INSERT INTO attendance(employee_id,business_date,check_in_at,status,scheduled_start_at,scheduled_end_at,grace_minutes)
        SELECT id, DATE '2040-01-02',now(),'present',now(),now()+interval '8 hours',0
        FROM employees WHERE name='Synthetic Recovery';
      INSERT INTO attendance_evidence(attendance_id,event_type,object_key,mime,byte_size,sha256)
        SELECT a.id,'check_in','{row['object_key']}','image/jpeg',{row['byte_size']},'{row['sha256']}'
        FROM attendance a JOIN employees e ON e.id=a.employee_id WHERE e.name='Synthetic Recovery';
      GRANT CONNECT ON DATABASE {db} TO sipdes_backup;
      GRANT USAGE ON SCHEMA public TO sipdes_backup;
      GRANT SELECT(object_key,mime,byte_size,sha256) ON attendance_evidence TO sipdes_backup;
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
