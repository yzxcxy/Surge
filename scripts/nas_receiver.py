"""Single-server deployment receiver. No shell commands or Docker options in its protocol."""
import base64
from contextlib import contextmanager
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import sys
import tempfile

import nas_engine as engine
from nas_prepare import validate

MAX_PACKET = 12 * 1024 * 1024
PHASES = ('build', 'preflight', 'backup', 'switch', 'health', 'cleanup')
VERSION = r'v[0-9]{14}-[0-9a-f]{12}'
DIGEST = r'[0-9a-f]{64}'


class Interrupted(BaseException):
    """Unwind Docker cleanup even if a retry loop normally handles Exception."""


def terminate(signum, frame):
    # A second TERM should not interrupt cleanup of a half-started container.
    signal.signal(signum, signal.SIG_IGN)
    raise Interrupted()


def freeze(files):
    validate(files)
    return json.dumps({k: base64.b64encode(data).decode('ascii') for k, data in files.items()},
                      sort_keys=True, separators=(',', ':')).encode('ascii')


def unpack(request):
    if set(request) != {'op', 'version', 'sha256', 'files'}:
        raise ValueError()
    files = {k: base64.b64decode(v, validate=True) for k, v in request['files'].items()}
    sha = hashlib.sha256(freeze(files)).hexdigest()
    version = request['version']
    if (sha != request['sha256'] or not re.fullmatch(VERSION, version)
            or not version.endswith('-' + sha[:12])):
        raise ValueError()
    dt.datetime.strptime(version[1:15], '%Y%m%d%H%M%S')
    return files


def parse_json(raw):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError('duplicate fields')
        return result
    return json.loads(raw, object_pairs_hook=unique)


def read_json(path):
    return parse_json(path.read_bytes()) if path.exists() else {}


def save(path, data):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as out:
        json.dump(data, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


@contextmanager
def exclusive(home):
    with (home / 'lock').open('ab') as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise engine.EngineError('busy') from None
        yield


def target_info(home, last):
    # An interrupted data transition must block even the readiness check.
    if last.get('state') in ('failed', 'running') and last.get('phase') in PHASES[2:]:
        raise engine.EngineError('recovery_needed')
    pinned = read_json(home / 'target.json')
    current = engine.discover(pinned.get('name'))
    if pinned and {**current, 'image': pinned['image']} != pinned:
        raise engine.EngineError('target_changed')
    expected = last.get('image') or last.get('previous_image')
    if expected and current['image'] != expected:
        raise engine.EngineError('image_changed')
    if pinned:
        engine.check_lineage(current['name'], home / 'backups')
    return pinned or current


def receive(home, request):
    op = request.get('op')
    status = home / 'status.json'
    if home.is_symlink() or (home.exists() and (not home.is_dir() or
            home.stat().st_uid != os.geteuid() or home.stat().st_mode & 0o077)):
        raise engine.EngineError('insecure_state')
    if request == {'op': 'status'}:
        latest = read_json(status)
        return {key: latest[key] for key in ('state', 'phase', 'version', 'sha256', 'code', 'image')
                if key in latest} or {'state': 'idle'}
    if request == {'op': 'check'}:
        target = target_info(home, read_json(status))
        return {'state': 'ready', 'type': 'compose' if target['compose'] else 'standalone'}
    if op != 'deploy':
        raise ValueError()
    files = unpack(request)
    sha, version = request['sha256'], request['version']
    index = hashlib.sha256(files['web/index.html']).hexdigest()
    if not home.exists():
        home.mkdir(mode=0o700, exist_ok=True)
    if home.is_symlink() or home.stat().st_uid != os.geteuid() or home.stat().st_mode & 0o077:
        raise engine.EngineError('insecure_state')
    with exclusive(home):
        last = read_json(status)
        target = target_info(home, last)
        if last.get('state') == 'ok' and last.get('sha256') == sha:
            engine.validate_active(target, last['image'], index)
            return {**last, 'state': 'unchanged'}
        if last and version[:15] <= last['version'][:15]:
            raise engine.EngineError('stale_version')
        if not (home / 'target.json').exists():
            save(home / 'target.json', target)
        report = {'state': 'running', 'version': version, 'sha256': sha, 'phase': 'build',
                  'previous_image': last.get('image') or last.get('previous_image') or target['image']}

        def phase(name):
            if name not in PHASES:
                raise ValueError()
            report['phase'] = name
            save(status, report)

        with tempfile.TemporaryDirectory(dir=home) as staging:
            path = Path(staging)
            for name, content in files.items():
                (path / name).parent.mkdir(exist_ok=True)
                (path / name).write_bytes(content)
            phase('build')
            try:
                image = engine.deploy(target, path, version, home / 'backups', phase)
                if not re.fullmatch('sha256:' + DIGEST, image):
                    raise ValueError()
                report.update(state='ok', image=image)
                report.pop('previous_image')
            except Interrupted:
                report.update(state='failed', code='interrupted')
            except Exception as exc:
                report.update(state='failed', code=error_code(exc))
            save(status, report)
        return {k: v for k, v in report.items() if k != 'previous_image'}


def error_code(exc):
    if isinstance(exc, engine.EngineError) and re.fullmatch('[a-z_]{1,48}', exc.code):
        return exc.code
    return 'operation_failed'


def handle(home, raw):
    try:
        if len(raw) > MAX_PACKET:
            raise ValueError()
        request = parse_json(raw)
        if not isinstance(request, dict):
            raise ValueError()
        return receive(home, request)
    except (ValueError, AttributeError, TypeError, RecursionError):
        return {'state': 'failed', 'code': 'invalid_request'}
    except Exception as exc:
        return {'state': 'failed', 'code': error_code(exc)}


def main():
    os.umask(0o077)
    state = Path.home() / '.surge-deploy'
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', DOCKER_HOST='unix:///var/run/docker.sock',
                      HOME=str(state.parent), LANG='C.UTF-8')
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, terminate)
    # No writes before the complete SSH request has arrived.
    try:
        result = handle(state, sys.stdin.buffer.read(MAX_PACKET + 1))
    except Interrupted:
        result = {'state': 'failed', 'code': 'interrupted'}
    print(json.dumps(result, separators=(',', ':')))


if __name__ == '__main__':
    main()
