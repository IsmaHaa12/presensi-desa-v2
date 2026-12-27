"""Bounded same-host recovery drill. Only newly created containers and generation directories."""
import base64
import json
import os
import re
import secrets
import shutil
import sys
import time
from datetime import datetime, timezone
from contextlib import ExitStack, contextmanager
from pathlib import Path

from bounded import capture
from pilot import (Generation, Rejected, Verifier, crypto, diagnostic, digest, enc,
                   fixture, packed, reconcile, require, validate)
from postgres_fixture import PGDATA, endpoint_guard, socket_sql, storage_identity
from drill_bundle import archive, recover
from safe_files import Directory, checkout

REPO = Path(__file__).absolute().parents[2]
AMD = 'sha256:a14efa697bb582f59212a4f2005ba9429e8d5d1211c0473420c5355b81413006'
INDEX = 'sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325'
SCRATCH = ('/tmp', '/var/run/postgresql')
ENV = {k: v for k, v in os.environ.items() if k.upper() in
       ('PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA')}


def docker(args, data=b'', extra=None):
    host = 'npipe:////./pipe/dockerDesktopLinuxEngine' if os.name == 'nt' else 'unix:///var/run/docker.sock'
    return capture(['docker', '--host', host, *args], data=data, env={**ENV, **(extra or {})},
                   limit=1024**2, timeout=45)


def app(payload):
    return capture([shutil.which('node'), REPO/'apps/api/test/recovery-drill.mjs'], data=packed(payload),
                   env={**ENV, 'NODE_ENV':'production', 'AUTH_ORIGIN':'https://sipdes.example.test',
                        'AUTH_CSRF_SECRET':secrets.token_urlsafe(32)}, timeout=20)


def reject(action):
    try:
        action()
    except (Rejected, ValueError, OSError):
        return
    raise Rejected('Negative recovery case unexpectedly succeeded.')


class Cluster:
    def __init__(self, cid, identity, port):
        self.cid, self.identity, self.port = cid, identity, port
        self.runtime = secrets.token_hex(32)
        self.migration = secrets.token_hex(32)
        self.binding = secrets.token_hex(32)

    def sql(self, query):
        return socket_sql(lambda args, stmt: docker(args, stmt.encode()).decode().strip(), self.cid, 'sipdes',
                          'sipdes', endpoint_guard(*self.identity, 'sipdes') + '\nSET search_path=public,pg_catalog;\n' + query)

    def tool(self, name, role, flags, data=b''):
        return docker(['exec', '-i', self.cid, 'env','-i','PATH=/usr/local/bin:/usr/bin:/bin',
                       'timeout','-s','KILL','30',name,'-h','/var/run/postgresql','-p','5432','-U',role,
                       '-d','sipdes',*flags], data)

    def url(self, role, password):
        return f'postgresql://{role}:{password}@127.0.0.1:{self.port}/sipdes'

    def roles(self):
        self.sql(f"""
          CREATE ROLE sipdes_owner NOLOGIN;
          CREATE ROLE sipdes_runtime LOGIN NOINHERIT PASSWORD '{self.runtime}';
          CREATE ROLE sipdes_migrator LOGIN NOINHERIT PASSWORD '{self.migration}';
          CREATE ROLE sipdes_backup LOGIN NOINHERIT PASSWORD '{secrets.token_hex(32)}';
          CREATE ROLE sipdes_restore LOGIN NOINHERIT PASSWORD '{secrets.token_hex(32)}';
          GRANT sipdes_owner TO sipdes_migrator,sipdes_restore WITH INHERIT FALSE, SET TRUE;
          ALTER DATABASE sipdes OWNER TO sipdes_owner; ALTER SCHEMA public OWNER TO sipdes_owner;
          REVOKE ALL ON DATABASE sipdes FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC;
          GRANT CONNECT ON DATABASE sipdes TO sipdes_migrator,sipdes_runtime,sipdes_backup,sipdes_restore;
          ALTER DATABASE sipdes SET sipdes.drill_identity='{self.binding}';
        """)


class Interrupted(Rejected):
    """A deterministic interruption at an actual drill boundary."""


@contextmanager
def acquired(kind, name, label, create, lose_reply=False):
    # The exact name and random per-run label are registered before crossing the daemon boundary.
    container = kind == 'container'
    list_args = [kind, 'ls', '--no-trunc', '--filter', 'name='+name, '--format',
                 '{{.ID}} {{.Names}}' if container else '{{.ID}} {{.Name}}']
    if container:
        list_args.append('--all')

    def lookup():
        matches = [line.split()[0] for line in docker(list_args).decode().splitlines()
                   if line.split()[1:] == [name]]
        require(len(matches) <= 1, 'Ambiguous disposable resource.')
        return matches[0] if matches else None

    require(lookup() is None, 'Disposable name already occupied.')
    receipt = None
    try:
        raw = create()
        if lose_reply:
            raise Interrupted('Injected lost creation response.')
        parsed = raw.decode().strip()
        require(re.fullmatch('[a-f0-9]{64}', parsed), 'Malformed creation receipt.')
        receipt = parsed
        require(lookup() == receipt, 'Creation identity mismatch.')
        yield receipt
    finally:
        try:
            obj = lookup()
            if obj is None and receipt is None:
                raise Rejected('Creation outcome indeterminate.')
            if obj:
                require(re.fullmatch('[a-f0-9]{64}',obj) and receipt in (obj,None), 'Cleanup receipt mismatch.')
                labels = '.Config.Labels' if container else '.Labels'
                owner = docker([kind,'inspect','--format','{{index '+labels+' "sipdes.r3c"}}',obj])
                require(owner.decode().strip()==label,'Cleanup ownership mismatch.')
                docker([kind,'rm',*(['-f'] if container else []),obj])
            require(lookup() is None, 'Disposable resource remains.')
        except Exception:
            raise Rejected('Unverified disposable '+kind+' disposition: '+name+' (run '+label+').') from None


@contextmanager
def cluster(image, label, network, lose_reply=False):
    name = 'sipdes-r3c-' + secrets.token_hex(12)
    # Validate the full specification before first boot/initialization. No host data mounts.
    args = ['create','--pull','never','--platform','linux/amd64','--name',name,'--label','sipdes.r3c='+label,
            '--network',network,'--user','70:70','--cap-drop','ALL','--security-opt','no-new-privileges','--read-only',
            '--memory','512m','--cpus','2','--log-driver','none','-p','127.0.0.1::5432',
            '--tmpfs',PGDATA+':rw,size=256m,uid=70,gid=70,mode=0700',
            '--tmpfs','/tmp:rw,size=16m,mode=1777','--tmpfs','/var/run/postgresql:rw,size=4m,uid=70,gid=70',
            '-e','POSTGRES_DB=sipdes','-e','POSTGRES_USER=sipdes','-e','POSTGRES_PASSWORD',image]
    with acquired('container',name,label,lambda: docker(args, extra={'POSTGRES_PASSWORD':secrets.token_hex(32)}),
                  lose_reply) as cid:
        def inspect(field):
            return docker(['inspect','--format',field,cid]).decode().strip()
        host = json.loads(inspect('{{json .HostConfig}}'))
        require(inspect('{{index .Config.Labels "sipdes.r3c"}}') == label and inspect('{{.Config.Image}}') == image
                and host['ReadonlyRootfs'] and not host.get('Binds') and not host.get('Mounts')
                and set(host['Tmpfs']) == {PGDATA,*SCRATCH} and not host.get('VolumesFrom')
                and host['NetworkMode']==network and host['Memory']==512*1024**2
                and host['CapDrop']==['ALL'] and not host['Privileged']
                and set(host['PortBindings'])=={'5432/tcp'} and len(host['PortBindings']['5432/tcp'])==1
                and host['PortBindings']['5432/tcp'][0]['HostIp']=='127.0.0.1'
                and all(m['Type']=='tmpfs' for m in json.loads(inspect('{{json .Mounts}}')) or []),
                'Unexpected container configuration.')
        docker(['start',cid])
        for _ in range(100):
            try:
                docker(['exec',cid,'pg_isready','-h','127.0.0.1','-p','5432','-U','sipdes','-d','sipdes'])
                break
            except Rejected:
                time.sleep(.2)
        else:
            raise Rejected('Disposable database failed readiness.')
        identity = storage_identity(lambda a:docker(a).decode().strip(),cid,SCRATCH)
        binding = docker(['port',cid,'5432/tcp']).decode().strip()
        require(re.fullmatch(r'127\.0\.0\.1:\d+',binding), 'Invalid disposable binding.')
        port = int(binding.split(':')[1])
        require(port not in (5432,55432), 'Protected port rejected.')
        yield Cluster(cid, identity, port)


def migrate(src):
    prisma = REPO/'apps/api'
    # Explicit deploy identity; no inherited application settings or user .env.
    capture([shutil.which('node'), prisma/'node_modules/prisma/build/index.js','migrate','deploy',
             '--config',prisma/'prisma.config.ts'], env={**ENV, 'MIGRATION_DATABASE_URL':
             src.url('sipdes_migrator',src.migration)+'?options=-c%20role%3Dsipdes_owner'},timeout=40)
    base = prisma/'prisma'
    grants = (base/'deployment-grants.sql').read_text().replace(r'\ir runtime-grants.sql',
                                                               (base/'runtime-grants.sql').read_text())
    src.sql("\\set app_schema public\n\\set runtime_role sipdes_runtime\nSET ROLE sipdes_owner;\n"+grants+
            '\nGRANT USAGE ON SCHEMA public TO sipdes_backup; GRANT SELECT ON ALL TABLES IN SCHEMA public TO sipdes_backup;'
            ' GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sipdes_backup;')
    files = sorted((base/'migrations').glob('*/migration.sql'))
    result = src.sql("SELECT migration_name || ' ' || checksum FROM _prisma_migrations ORDER BY migration_name")
    deployed = dict(line.split() for line in result.splitlines())
    require(len(files)==len(deployed)==8 and all(deployed.get(f.parent.name) in {
        digest(f.read_bytes()), digest(f.read_bytes().replace(b'\r\n',b'\n'))} for f in files),
        'Migration history mismatch.')


def inventory(db):
    data = db.sql('SELECT row_to_json(r) FROM (SELECT object_key,mime,byte_size,sha256 FROM attendance_evidence ORDER BY id LIMIT 4) r')
    rows = [json.loads(line) for line in data.splitlines()]
    validate(rows)
    return rows


def seed(src, directory, auth, sessions, replay):
    src.sql(f"""INSERT INTO users(username,password_hash,role) VALUES
      ('synthetic-admin','{auth['hash']}','admin'),('synthetic-disabled','{auth['hash']}','employee'),
      ('synthetic-worker','{auth['hash']}','employee'),('synthetic-other','{auth['hash']}','employee'),
      ('synthetic-enroll','{auth['hash']}','admin');
      INSERT INTO auth_sessions(user_id,token_digest,created_at,idle_expires_at,absolute_expires_at,mfa_verified_at,revoked_at)
        VALUES(1,'{sessions["active"]}',now(),now()+interval '5 minutes',now()+interval '10 minutes',now(),NULL),
              (1,'{sessions["expired"]}',now()-interval '2 hours',now()-interval '1 hour',now()-interval '1 hour',now()-interval '2 hours',NULL),
              (1,'{sessions["revoked"]}',now(),now()+interval '5 minutes',now()+interval '10 minutes',now(),now());
      INSERT INTO qr_challenges(token_digest,purpose,issued_at,expires_at,issuer_user_id)
        VALUES('{digest(replay['qr'].encode())}','check_in',now(),now()+interval '60 seconds',1);
      INSERT INTO admin_mfa(user_id,encrypted_secret,last_used_step) VALUES(1,'{auth['factor']}',0);
      INSERT INTO admin_mfa(user_id,grant_digest,grant_expires_at)
        VALUES(5,'{digest(replay['grant'].encode())}',now()+interval '5 minutes');
      INSERT INTO auth_mfa_challenges(token_digest,user_id,expires_at)
        VALUES('{replay['pending']}',1,now()+interval '5 minutes');
      INSERT INTO auth_recovery_codes(user_id,code_digest) VALUES(1,'{auth['digest']}');
      INSERT INTO employees(employee_code,name,position,user_id) VALUES('SIM-DRILL','Contoh','Simulasi',3),
        ('SIM-OTHER','Contoh Dua','Simulasi',4);
      INSERT INTO leave_requests(employee_id,start_date,end_date,category,reason) VALUES(1,'2025-01-04','2025-01-04','cuti','Simulasi');
      INSERT INTO audit_events(action,target_type,target_id) VALUES('drill.capture','fixture','1');
    """)
    for i in range(1,4):
        row = fixture(directory)
        src.sql(f"""INSERT INTO attendance(employee_id,business_date,check_in_at,status,scheduled_start_at,scheduled_end_at,grace_minutes)
          SELECT 1,day,shift,'present',shift,shift+interval '8 hours',0
          FROM (SELECT DATE '2025-01-01'+{i} AS day) d
          CROSS JOIN LATERAL (SELECT (day+TIME '08:00') AT TIME ZONE 'Asia/Jakarta' AS shift) s;
          INSERT INTO attendance_evidence(attendance_id,event_type,object_key,mime,byte_size,sha256)
          VALUES({i},'check_in','{row['object_key']}','image/jpeg',{row['byte_size']},'{row['sha256']}');""")

DIRECTORIES = ('source','destination','operator','custodian','deputy','records-authority',
               'archive','tampered','serving','held','source-held','torn-serving','torn-held')


def unlink(directory, name):
    directory.read(name, 2**20)
    os.unlink(name if directory.fd is not None else directory.path/name, dir_fd=directory.fd)


@contextmanager
def disk():
    # One new private directory, never adopt an interrupted or pre-existing slot.
    with checkout() as repo, ExitStack() as cleanup:
        name = 'r3c-synthetic-' + secrets.token_hex(12)
        require(shutil.disk_usage(repo.path).free > 2 * 1024**3, 'Insufficient staging headroom.')
        with repo.child(name, create=True) as root:
            cleanup.callback(os.rmdir,name if repo.fd is not None else repo.path/name,dir_fd=repo.fd)
            dirs = {}
            for_cleanup = []
            try:
                with ExitStack() as stack:
                    for entry in DIRECTORIES:
                        dirs[entry] = stack.enter_context(root.child(entry, create=True))
                        for_cleanup.append(entry)
                    yield dirs
            finally:
                for entry in for_cleanup:
                    with root.child(entry) as child:
                        for item in child.names(80):
                            unlink(child, item)
                    os.rmdir(entry if root.fd is not None else root.path/entry,dir_fd=root.fd)
                require(not root.names(0), 'Staging cleanup incomplete.')
        cleanup.close()
        require(not os.path.lexists(repo.path/name), 'Disposable staging remains.')


@contextmanager
def private_network(label, lose_reply=False):
    name = 'sipdes-r3c-'+secrets.token_hex(12)
    args = ['network','create','--driver','bridge','--opt','com.docker.network.bridge.enable_ip_masquerade=false',
            '--label','sipdes.r3c='+label,'--opt','com.docker.network.bridge.enable_icc=false',name]
    with acquired('network',name,label,lambda: docker(args),lose_reply) as net:
        yield net


def lost_reply(context):
    try:
        with context:
            raise Rejected('Lost receipt accepted.')
    except Interrupted:
        return


def target_guard(source, dest, authorized):
    require((dest.cid,dest.identity,dest.port) == authorized and source.cid != dest.cid and source.identity[0] != dest.identity[0]
            and source.port != dest.port, 'Recovery destination rejected.')
    require(dest.sql("SELECT to_regclass('public.users') IS NULL AND NOT EXISTS "
                     "(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)") == 't',
            'Destination already occupied.')


def sealed_image():
    require(datetime.now(timezone.utc).date().isoformat() < '2027-01-19', 'Image exception expired.')
    ref = 'docker.io/library/postgres@'
    if os.name == 'nt':
        details = json.loads(docker(['image','inspect',ref+INDEX,'--platform','linux/amd64',
                                     '--format','{{json .Descriptor}}']))
        require(details['digest'] == AMD, 'Cached platform image rejected.')
        return ref+INDEX
    result = docker(['image','inspect',ref+AMD,'--format','{{.Os}}/{{.Architecture}}'])
    require(result.strip() == b'linux/amd64', 'Cached platform image rejected.')
    return ref+AMD


def snapshot(db):
    # Full logical contents, all schema objects, ownership, column ACLs and sequence states.
    return digest(db.tool('pg_dump','sipdes',['--format=plain','--restrict-key=R3cLogicalParity']))


def role_matrix(db):
    return db.sql("""SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,rolbypassrls,
      has_database_privilege(oid,current_database(),'CONNECT'),has_database_privilege(oid,current_database(),'CREATE'),
      pg_has_role(oid,'sipdes_owner','SET') FROM pg_roles WHERE rolname LIKE 'sipdes_%' ORDER BY rolname""")


def exercise(dirs, image, net, label):
    with cluster(image,label,net) as src:
        print('Source identity and storage verified.', flush=True)
        src.roles()
        migrate(src)
        key = secrets.token_urlsafe(32)
        auth = json.loads(app(dict(mode='seed',key=key)))
        sessions = {state:secrets.token_hex(32) for state in ('active','expired','revoked')}
        replay = dict(qr='SIPDES1.'+secrets.token_urlsafe(32), grant=secrets.token_urlsafe(32),
                      pending=secrets.token_hex(32))
        seed(src,dirs['source'],auth,sessions,replay)
        print('Eight source migrations and synthetic fixtures established.', flush=True)
        # No service/cleanup processes are started. Deny new application and migration connections.
        roles = role_matrix(src)
        src.sql('ALTER ROLE sipdes_runtime NOLOGIN; ALTER ROLE sipdes_migrator NOLOGIN;')
        require(src.sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() "
                        "AND pid<>pg_backend_pid() AND backend_type='client backend'") == '0','Writer still active.')
        boundary = time.monotonic()
        boundary_utc = datetime.now(timezone.utc).isoformat()
        rows = inventory(src)
        require(len(rows)==3, 'Unexpected source inventory.')
        gen = Generation(dirs)
        gen.publish(rows)
        require(validate(gen.verify()) == validate(rows), 'Capture inventory mismatch.')
        reject(lambda: reconcile(dirs['serving'],rows))
        before = snapshot(src)
        dump = src.tool('pg_dump','sipdes_backup',['--format=custom'])
        docs = {r['object_key']:enc(dirs['source'].read(r['object_key'],r['byte_size'])) for r in rows}
        config = dict(database='sipdes',schema='public',zone='Asia/Jakarta',platformDigest=AMD)
        payload = packed(dict(dump=enc(dump), evidence=docs, logical=before,roles=roles,frozenRoles=role_matrix(src),
                              config=config,capturedAt=boundary_utc))
        archive(dirs,gen,payload,key)
        recover_args = (dirs,gen.verifier,gen.generation)
        require(recover(*recover_args)==(payload,key),'Published capture readback failed.')
        freeze_seconds = time.monotonic()-boundary
        # Use a second private directory to exercise on-disk substitution/corruption.
        for name in dirs['archive'].names(64):
            content = dirs['archive'].read(name,65536)
            dirs['tampered'].write_once(name,content if name != 'part-0' else content+b' ')
        reject(lambda: recover({**dirs,'archive':dirs['tampered']},gen.verifier,gen.generation))
        reject(lambda: recover(dirs,Verifier(dirs,'0'*64),gen.generation))
        reject(lambda: recover(*recover_args, replacement_key=enc(secrets.token_bytes(32))))
        # A later independent approval would make this intact generation stale.
        reject(lambda: recover(dirs,gen.verifier,secrets.token_hex(16)))
        deleted, held = [row['object_key'] for row in rows[:2]]
        src.sql('ALTER ROLE sipdes_runtime LOGIN;')
        require(app(dict(mode='consume',key=key,identity=src.binding,url=src.url('sipdes_runtime',src.runtime),
                         password=auth['password'],recovery=auth['recovery'],sessions=sessions))==b'verified',
                'Source recovery code was not accepted.')
        mutations = f"""UPDATE users SET active=false WHERE id=2;
                      UPDATE auth_sessions SET revoked_at=now() WHERE token_digest='{sessions["active"]}';
                      DELETE FROM attendance_evidence WHERE object_key='{deleted}';"""
        src.sql('BEGIN;'+mutations+'COMMIT;')
        unlink(dirs['source'],deleted)
        dirs['source-held'].write_once(held,dirs['source'].read(held,validate(rows)[held]['byte_size']))
        unlink(dirs['source'],held)
        reconcile(dirs['source-held'],[validate(rows)[held]])
        reconcile(dirs['source'],[r for r in inventory(src) if r['object_key']!=held])
        require(src.sql('SELECT NOT active FROM users WHERE id=2')=='t' and
                src.sql('SELECT used_at IS NOT NULL FROM auth_recovery_codes WHERE user_id=1')=='t'
                and deleted not in validate(inventory(src)), 'Post-capture decision fixture failed.')
        authority = crypto('identity')
        used_at = src.sql("SELECT to_char(used_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') FROM auth_recovery_codes WHERE user_id=1")
        decision = dict(usedAt=used_at,generation=gen.generation, capturedAt=boundary_utc, disabled=2, consumed=auth['digest'],
                        deleted=deleted, held=held, scope='complete-through-declaration')
        signed = gen.signed(decision,authority)
        dirs['records-authority'].write_once('decisions',signed)
        # Deputy receives a separate, run-specific approval through the simulated custody channel.
        pin = gen.verifier.trust_digest
        approved = (gen.generation,authority['public'],digest(signed))
        db_bytes = int(src.sql('SELECT pg_database_size(current_database())'))
        used = docker(['exec',src.cid,'df','-k',PGDATA]).splitlines()[-1].split()
        pgdata_bytes = int(used[-4])*1024
        disaster = time.monotonic()
        docker(['stop','--time','3',src.cid])
        del payload, docs, key, dump, gen, signed, decision, mutations
        print('Coordinated capture sealed. Source stopped; destination recovery started.', flush=True)
        with cluster(image,label,net) as dst:
            authorized_target = (dst.cid,dst.identity,dst.port)
            reject(lambda: target_guard(src,src,authorized_target))
            target_guard(src,dst,authorized_target)
            dst.roles()
            dst.sql('ALTER ROLE sipdes_runtime NOLOGIN; ALTER ROLE sipdes_migrator NOLOGIN;')
            verifier = Verifier(dirs,pin)
            raw, recovered_key = recover(dirs,verifier,approved[0])
            capture_data = json.loads(raw)
            require(capture_data['config']==config, 'Recovered configuration rejected.')
            restored_dump = base64.b64decode(capture_data['dump'],validate=True)
            verified_rows = verifier.verify()
            files = {k:base64.b64decode(v,validate=True) for k,v in capture_data['evidence'].items()}
            expected = validate(verified_rows)
            require(files.keys()==expected.keys() and all(len(v)==expected[k]['byte_size'] and
                    digest(v)==expected[k]['sha256'] for k,v in files.items()),'Archive evidence mismatch.')
            ctl = dirs['records-authority'].read('decisions',65536)
            require(digest(ctl)==approved[2],'Disposition coverage rejected.')
            decision = Verifier.authenticated(ctl,approved[1])
            require(decision['generation']==approved[0] and decision['capturedAt']==capture_data['capturedAt']
                    and decision['scope']=='complete-through-declaration'
                    and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}',decision['usedAt'])
                    and decision['disabled']==2 and re.fullmatch('[a-f0-9]{64}',decision['consumed'])
                    and decision['deleted'] in expected and decision['held'] in expected
                    and decision['deleted']!=decision['held'], 'Disposition rejected.')
            def restore(data, binding):
                target_guard(src,dst,authorized_target)
                # Render authenticated custom input offline. Guard and replay share one pinned
                # restore-login connection and transaction; no --create or database reconnect.
                script = docker(['exec','-i',dst.cid,'env','-i','PATH=/usr/local/bin:/usr/bin:/bin',
                                 'timeout','-s','KILL','30','pg_restore','--file=-'],data)
                guard = f"""DO $$ BEGIN
                  IF session_user <> 'sipdes_restore' OR inet_server_addr() IS NOT NULL
                    OR current_database() <> 'sipdes' OR current_setting('port') <> '5432'
                    OR current_setting('sipdes.drill_identity',true) IS DISTINCT FROM '{binding}'
                    OR floor(extract(epoch from pg_postmaster_start_time()))::bigint <> {dst.identity[2]}
                  THEN RAISE EXCEPTION 'Restore endpoint mismatch'; END IF;
                  END $$; SET ROLE sipdes_owner;
"""
                dst.tool('psql','sipdes_restore',['-Xq','-v','ON_ERROR_STOP=1','-1','-f','-'],guard.encode()+script)
            # Closing this real restore-role connection with uncommitted DDL must roll it back.
            dst.tool('psql','sipdes_restore',['-Xq','-v','ON_ERROR_STOP=1'],
                     b'BEGIN; SET ROLE sipdes_owner; CREATE TABLE public.interrupted_drill(id int);')
            target_guard(src,dst,authorized_target)
            reject(lambda: restore(restored_dump[:len(restored_dump)//2],dst.binding))
            reject(lambda: restore(restored_dump,src.binding))
            target_guard(src,dst,authorized_target)
            restore(restored_dump,dst.binding)
            require(snapshot(dst)==capture_data['logical'] and role_matrix(dst)==capture_data['frozenRoles']
                    and validate(inventory(dst))==expected,
                    'Restored logical schema, ACLs, data or inventory differs.')
            reject(lambda: target_guard(src,dst,authorized_target))
            deleted, held = decision['deleted'], decision['held']
            def replay_decision(decision_digest, stop=None, publication=None):
                if publication is None:
                    publication = dirs
                # The exclusive disposable target accepts one recovery decision set.
                dst.sql(f"""BEGIN;
                  LOCK TABLE audit_events IN SHARE ROW EXCLUSIVE MODE;
                  DO $$ BEGIN
                    IF EXISTS (SELECT FROM audit_events WHERE action='drill.reconciled') THEN
                      IF (SELECT count(*) FROM audit_events WHERE action='drill.reconciled') <> 1
                        OR NOT EXISTS (SELECT FROM audit_events WHERE action='drill.reconciled'
                          AND target_id='{approved[0]}' AND metadata->>'digest'='{decision_digest}')
                      THEN RAISE EXCEPTION 'Conflicting recovery decision'; END IF;
                      RETURN;
                    END IF;
                    UPDATE users SET active=false WHERE id=2;
                    UPDATE auth_recovery_codes SET used_at='{decision['usedAt']}+00' WHERE user_id=1
                       AND code_digest='{decision['consumed']}' AND used_at IS NULL;
                    IF NOT FOUND THEN RAISE EXCEPTION 'Recovery code mismatch'; END IF;
                    UPDATE auth_sessions SET revoked_at=now() WHERE revoked_at IS NULL;
                    UPDATE auth_mfa_challenges SET consumed_at=now(),encrypted_setup=NULL WHERE consumed_at IS NULL;
                    UPDATE admin_mfa SET grant_digest=NULL,grant_expires_at=NULL;
                    UPDATE qr_challenges SET revoked_at=GREATEST(now(),issued_at) WHERE revoked_at IS NULL;
                    DELETE FROM attendance_evidence WHERE object_key='{deleted}';
                    INSERT INTO audit_events(action,target_type,target_id,metadata)
                      VALUES('drill.reconciled','generation','{approved[0]}',jsonb_build_object('digest','{decision_digest}'));
                  END $$; COMMIT;""")
                if stop=='sql':
                    raise Interrupted('Injected post-commit interruption.')
                for name,data in files.items():
                    if name == deleted:
                        continue
                    target = publication['held' if name==held else 'serving']
                    try:
                        target.write_once(name,data)
                    except FileExistsError:
                        require(target.read(name,len(data))==data,'Published object conflicts with decision.')
                    if stop=='file':
                        raise Interrupted('Injected publication interruption.')
                if stop=='release':
                    raise Interrupted('Injected pre-release interruption.')

            for stop in ('sql','file','release'):
                try:
                    replay_decision(approved[2],stop)
                except Interrupted:
                    pass
                else:
                    raise Rejected('Expected interruption missing.')
                require(role_matrix(dst)==capture_data['frozenRoles'],'Interrupted target escaped quarantine.')
                if stop=='sql':
                    committed = snapshot(dst)
                    # Model a torn write in a second private publication stage.
                    torn = {name:dirs['torn-'+name] for name in ('serving','held')}
                    prefix = files[held][:len(files[held])//2]
                    torn['held'].write_once(held,prefix)
                    try:
                        replay_decision(approved[2],publication=torn)
                    except Rejected as error:
                        require(str(error)=='Published object conflicts with decision.','Unexpected torn-file rejection.')
                    else:
                        raise Rejected('Torn publication accepted.')
                    require(torn['held'].read(held,len(files[held]))==prefix and
                            role_matrix(dst)==capture_data['frozenRoles'],'Torn stage changed or escaped quarantine.')
                require(snapshot(dst)==committed,'Replay changed committed state.')
            reject(lambda: replay_decision(secrets.token_hex(32)))
            replay_decision(approved[2])
            require(snapshot(dst)==committed and dst.sql("SELECT count(*) FROM audit_events WHERE action='drill.reconciled'")=='1'
                    and dst.sql(f"SELECT used_at='{used_at}+00'::timestamptz FROM auth_recovery_codes WHERE user_id=1")=='t',
                    'Reconciliation parity rejected.')
            remaining = inventory(dst)
            require(len(remaining)==2 and {r['object_key'] for r in remaining}==expected.keys()-{deleted},
                    'Restored disposition mismatch.')
            reconcile(dirs['held'],[r for r in remaining if r['object_key']==held])
            reconcile(dirs['serving'],[r for r in remaining if r['object_key']!=held])
            require(dst.sql('SELECT count(*) FROM qr_challenges WHERE revoked_at IS NOT NULL')=='1',
                    'Restored QR revocation failed.')
            # The normal runtime credential and migrator remain unusable during probes.
            probe_password = secrets.token_hex(32)
            dst.sql(f"ALTER ROLE sipdes_runtime LOGIN CONNECTION LIMIT 4 PASSWORD '{probe_password}'")
            try:
                out = app(dict(mode='verify',key=recovered_key,identity=dst.binding,sessions=sessions,replay=replay,
                               serving=str(dirs['serving'].path),url=dst.url('sipdes_runtime',probe_password),
                               **{k:auth[k] for k in ('password','recovery','secret')}))
                require(out==b'verified','Restored application rejected.')
            finally:
                dst.sql(f"ALTER ROLE sipdes_runtime NOLOGIN CONNECTION LIMIT -1 PASSWORD '{dst.runtime}'")
            dst.sql('ALTER ROLE sipdes_runtime LOGIN; ALTER ROLE sipdes_migrator LOGIN;')
            require(role_matrix(dst)==capture_data['roles'],'Release privileges differ from captured roles.')
            ready = time.monotonic()
            result = dict(rpoSeconds=round(disaster-boundary,3),rtoSeconds=round(ready-disaster,3),
                          captureReadbackSeconds=round(freeze_seconds,3),databaseBytes=db_bytes,sourcePgdataUsedBytes=pgdata_bytes,
                          customDumpBytes=len(restored_dump),filePayloadBytes=Directory.written,
                          capturedEvidence=len(rows),servingEvidence=1,heldEvidence=1,deletedEvidence=1)
            require(result['rpoSeconds']<=86400 and result['rtoSeconds']<=28800,'Provisional recovery target missed.')
            return result


def run():
    started = time.monotonic()
    require(len(sys.argv)==1, 'Drill accepts no resource selectors.')
    image = sealed_image()
    label = secrets.token_hex(12)
    try:
        lost_reply(private_network(label, lose_reply=True))
        with private_network(label) as net, disk() as dirs:
            lost_reply(cluster(image,label,net,lose_reply=True))
            result = exercise(dirs,image,net,label)
    finally:
        for args in (['ps','-aq'], ['network','ls','-q'], ['volume','ls','-q']):
            try:
                require(not docker([*args,'--filter','label=sipdes.r3c='+label]).strip(), 'Resource remains.')
            except Rejected:
                raise Rejected('Final inventory unresolved for '+args[0]+' in run '+label+'.') from None
    print(json.dumps({**result,'totalSeconds':round(time.monotonic()-started,3),'cleanup':'verified'},sort_keys=True))


if __name__ == '__main__':
    sys.exit(diagnostic(run))
