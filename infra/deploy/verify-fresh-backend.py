#!/usr/bin/env python3
"""Exercise a fresh API image using only disposable, labelled Docker resources."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import time
import uuid

LABEL = 'wirehouse.fresh-verification'


def image_reference(value):
    if not re.fullmatch(r'[a-z0-9][a-zA-Z0-9_.:/@-]{0,255}', value):
        raise ValueError('Invalid Docker image reference')
    return value


def owned_resource_name(name, run_id):
    return bool(re.fullmatch(r'[0-9a-f]{24}', run_id)) and bool(re.fullmatch(
        re.escape('wh-fresh-' + run_id) + r'-(net|db|api|migrate|migrate-again|create-admin|duplicate-admin)', name))


def run(args, step, *, timeout=90, data=None, check=True):
    completed = subprocess.run(args, input=data, capture_output=True, timeout=timeout)
    if check and completed.returncode:
        # Never reproduce commands, environment or application output in errors.
        raise RuntimeError('Fresh verification failed: ' + step)
    return completed


def remove_owned_resource(kind, name, run_id):
    if kind not in ['container', 'network'] or not owned_resource_name(name, run_id):
        raise RuntimeError('Refusing to remove an unowned resource')
    inspected = run(['docker', kind, 'inspect', '--format', '{{json .}}', name], 'inspect cleanup target', check=False)
    if inspected.returncode:
        if re.search(r'no such (container|object|network)|network [a-z0-9-]+ not found', inspected.stderr.decode(errors='replace'), re.I):
            return
        raise RuntimeError('Cannot verify cleanup target')
    value = json.loads(inspected.stdout)
    labels = value.get('Labels', {}) if kind == 'network' else value.get('Config', {}).get('Labels', {})
    if labels.get(LABEL) != run_id:
        raise RuntimeError('Resource ownership label mismatch')
    run(['docker', kind, 'rm', *(['--force'] if kind == 'container' else []), name], 'remove owned ' + kind)


def verify(image, postgres_image, output):
    image_reference(image); image_reference(postgres_image)
    run_id = uuid.uuid4().hex[:24]
    prefix = 'wh-fresh-' + run_id
    network, db, api = prefix + '-net', prefix + '-db', prefix + '-api'
    owned_containers = []
    network_created = False
    result = {'schemaVersion': 1, 'passed': False, 'productionTouched': False, 'portsPublished': False, 'credentialsRecorded': False}
    output = Path(output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    report = output / ('fresh-' + run_id + '.json')

    try:
        run(['docker', 'image', 'inspect', image], 'find API image')
        run(['docker', 'image', 'inspect', postgres_image], 'find PostgreSQL image')
        network_created = True
        run(['docker', 'network', 'create', '--internal', '--label', LABEL + '=' + run_id, network], 'create private network')
        with tempfile.TemporaryDirectory(prefix='wirehouse-fresh-') as working:
            working = Path(working)
            password, jwt, admin_password = secrets.token_hex(24), secrets.token_hex(40), secrets.token_hex(24)
            pg_env = working / 'postgres.env'
            api_env, admin_env = working / 'api.env', working / 'initial-admin.env'
            pg_env.write_text('POSTGRES_DB=wirehouse\nPOSTGRES_USER=wirehouse\nPOSTGRES_PASSWORD=' + password + '\n')
            common = ('NODE_ENV=production\nEXCHANGE_ENVIRONMENT=test\nAPI_HOST=0.0.0.0\nAPI_PORT=3001\n'
                      'DATABASE_URL=postgresql://wirehouse:' + password + '@' + db + ':5432/wirehouse\n'
                      'JWT_ACCESS_SECRET=' + jwt + '\nREDIS_URL=\nFILE_STORAGE_DRIVER=local\nFILE_SCAN_DRIVER=off\n'
                      'WAREHOUSE_DOCUMENTS_PATH=/data/documents\nWAREHOUSE_TICKET_ATTACHMENTS_PATH=/data/ticket-attachments\n'
                      'NOTIFICATION_CHANNELS=in_app\nOTP_DELIVERY_CHANNELS=\nALLOW_OTP_WITHOUT_DELIVERY=false\n')
            api_env.write_text(common)
            admin_env.write_text(common + 'INITIAL_ADMIN_NAME=Deployment verification\nINITIAL_ADMIN_EMAIL=acceptance@example.invalid\nINITIAL_ADMIN_PASSWORD=' + admin_password + '\n')
            for f in [pg_env, api_env, admin_env]:
                f.chmod(0o600)
            owned_containers.append(db)
            run(['docker', 'run', '-d', '--name', db, '--label', LABEL + '=' + run_id, '--network', network,
                 '--memory', '384m', '--cpus', '0.5', '--tmpfs', '/var/lib/postgresql/data:rw,size=192m',
                 '--env-file', str(pg_env), postgres_image], 'start empty database')
            for attempt in range(60):
                ready = run(['docker', 'exec', db, 'pg_isready', '-U', 'wirehouse', '-d', 'wirehouse'], 'wait for database', check=False)
                if ready.returncode == 0:
                    break
                time.sleep(1)
            else:
                raise RuntimeError('Fresh database startup deadline exceeded')

            def cli(suffix, script, env_file=api_env):
                name = prefix + '-' + suffix
                owned_containers.append(name)
                return run(['docker', 'run', '--rm', '--name', name, '--label', LABEL + '=' + run_id,
                            '--network', network, '--memory', '512m', '--cpus', '1',
                            '--tmpfs', '/data:rw,mode=0777,size=64m', '--env-file', str(env_file), image,
                            'node', *script], suffix, timeout=180, check=False)

            first = cli('migrate', ['apps/api/src/persistence/cli.js', 'migrate'])
            if first.returncode or json.loads(first.stdout)['status'] != 'initialized':
                raise RuntimeError('Fresh migration failed')
            second = cli('migrate-again', ['apps/api/src/persistence/cli.js', 'migrate'])
            if second.returncode or json.loads(second.stdout)['status'] != 'already-migrated':
                raise RuntimeError('Repeated migration was not idempotent')
            created = cli('create-admin', ['scripts/create-initial-admin.mjs'], admin_env)
            duplicate = cli('duplicate-admin', ['scripts/create-initial-admin.mjs'], admin_env)
            if created.returncode or duplicate.returncode == 0:
                raise RuntimeError('Initial administrator guard failed')
            admin_env.unlink()
            counts = run(['docker', 'exec', db, 'psql', '-XAt', '-U', 'wirehouse', '-d', 'wirehouse', '-c',
                          'SELECT (SELECT count(*) FROM warehouse.schema_migrations), (SELECT count(*) FROM warehouse.users);'], 'count fresh records').stdout.decode().strip().split('|')
            if int(counts[0]) < 34 or counts[1] != '1':
                raise RuntimeError('Unexpected fresh database contents')
            owned_containers.append(api)
            run(['docker', 'run', '-d', '--name', api, '--label', LABEL + '=' + run_id, '--network', network,
                 '--memory', '512m', '--cpus', '1', '--read-only', '--tmpfs', '/tmp:rw,noexec,size=16m',
                 '--tmpfs', '/data:rw,mode=0777,size=64m', '--env-file', str(api_env), image], 'start fresh API')
            probe = r'''
import fs from 'node:fs'; import crypto from 'node:crypto';
const credentials=JSON.parse(fs.readFileSync(0,'utf8'));
const request=async(path,body,token)=>{const r=await fetch('http://127.0.0.1:3001'+path,{signal:AbortSignal.timeout(10000),method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Forwarded-Proto':'https',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};};
let health;for(let i=0;i<60;i++){try{health=await request('/health');if(health.status===200)break;}catch{}await new Promise(r=>setTimeout(r,500));}
if(health?.status!==200||health.body.databaseBackend!=='postgres')throw Error('Fresh API health failed');
const spec=await request('/api/openapi.json');if(spec.status!==200||spec.body.openapi!=='3.1.1')throw Error('Packaged OpenAPI missing');
if((await request('/api/auth/me')).status!==401)throw Error('Anonymous access allowed');
const login=await request('/api/auth/staff/login',{...credentials,client:{transport:'native',deviceId:crypto.randomUUID(),deviceLabel:'Isolated deployment verification'}});
if(login.status!==200||!login.body.mfaSetupRequired||login.body.token)throw Error('Initial MFA enrollment missing');
if((await request('/api/auth/me',null,login.body.enrollmentToken)).status!==401)throw Error('Enrollment bypassed MFA');
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits='';for(const c of login.body.secret.replace(/=+$/,'')){const n=alphabet.indexOf(c);if(n<0)throw Error('Invalid TOTP secret');bits+=n.toString(2).padStart(5,'0');}
const key=Buffer.from((bits.match(/.{8}/g)||[]).map(b=>parseInt(b,2)));const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const h=crypto.createHmac('sha1',key).update(counter).digest();const o=h[19]&15;const code=String((h.readUInt32BE(o)&0x7fffffff)%1000000).padStart(6,'0');
const enrolled=await request('/api/auth/staff/enroll-2fa',{enrollmentToken:login.body.enrollmentToken,code});
if(enrolled.status!==200||!enrolled.body.token||!enrolled.body.user.totpEnabled)throw Error('MFA enrollment failed');
const me=await request('/api/auth/me',null,enrolled.body.token);if(me.status!==200||me.body.user?.role!=='admin')throw Error('First authenticated access failed');
fs.mkdirSync('/data/documents',{recursive:true});fs.writeFileSync('/data/documents/fresh-verification.txt','fresh deployment file');
if(fs.readFileSync('/data/documents/fresh-verification.txt','utf8')!=='fresh deployment file')throw Error('File storage not writable');
console.log(JSON.stringify({health:true,packagedOpenApi:true,anonymousDenied:true,initialMfaRequired:true,enrollmentCannotAccessWorkspace:true,firstAuthenticatedAdmin:true,fileStorageWritable:true}));
'''
            checked = run(['docker', 'exec', '-i', api, 'node', '--input-type=module', '-e', probe], 'verify fresh authenticated API', timeout=150,
                          data=json.dumps({'email':'acceptance@example.invalid','password':admin_password}).encode())
            result.update(json.loads(checked.stdout)); result.update({'passed': True, 'migrationCount': int(counts[0]), 'initialUsers': 1, 'repeatMigrationIdempotent': True, 'duplicateBootstrapDenied': True})
    finally:
        cleanup_errors = []
        for container in reversed(owned_containers):
            try: remove_owned_resource('container', container, run_id)
            except Exception: cleanup_errors.append('container')
        if network_created:
            try: remove_owned_resource('network', network, run_id)
            except Exception: cleanup_errors.append('network')
        result['cleanupComplete'] = not cleanup_errors
        report.write_text(json.dumps(result, indent=2) + '\n'); report.chmod(0o600)
        if cleanup_errors:
            raise RuntimeError('Some owned rehearsal resources require cleanup')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True)
    parser.add_argument('--postgres-image', default='postgres:16-alpine')
    parser.add_argument('--output-dir', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(verify(args.image, args.postgres_image, args.output_dir)))
    except Exception as error:
        print(json.dumps({'passed': False, 'error': str(error), 'credentialsRecorded': False}))
        raise SystemExit(1)
