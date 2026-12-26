#!/usr/bin/env python3
"""Verify, deliver over the owner's SSH session and check the committed receipt."""
import argparse
import datetime as dt
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import zipfile

from nas_prepare import verify
from nas_receiver import DIGEST, MAX_PACKET, PHASES, VERSION, freeze, parse_json

REPO = Path(__file__).resolve().parents[1]
MEMBERS = {'__main__.py': 'nas_receiver.py', 'nas_prepare.py': 'nas_prepare.py',
           'nas_engine.py': 'nas_engine.py', 'upgrade_docker.py': 'upgrade-docker.py'}

# This loader executes the exact helper sent by the SSH caller under their own
# uid. Neither the helper nor the release touches the writable NFS share.
BOOT = """
import hashlib,os,runpy,sys,tempfile
size=int(sys.argv[1])
data=sys.stdin.buffer.read(size)
if len(data)!=size or hashlib.sha256(data).hexdigest()!=sys.argv[2]:
    sys.exit(2)
with tempfile.TemporaryDirectory(dir='/tmp') as folder:
    app=os.path.join(folder,'update.pyz')
    with open(app,'xb') as out:
        out.write(data)
    runpy.run_path(app,run_name='__main__')
"""


def helper():
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as archive:
        for name, path in MEMBERS.items():
            archive.writestr(zipfile.ZipInfo(name), (REPO / 'scripts' / path).read_bytes(),
                             compress_type=zipfile.ZIP_DEFLATED)
    return data.getvalue()


def ssh_args():
    local = REPO / '.surge-nas.json'
    config = json.loads(local.read_bytes()) if local.is_file() and not local.is_symlink() else {}
    host = os.environ.get('SURGE_NAS_HOST') or config.get('host', '')
    port = str(os.environ.get('SURGE_NAS_PORT') or config.get('port', 22))
    if not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]*', host):
        raise ValueError('请在本地指定 SURGE_NAS_HOST，格式为 用户名@主机。')
    if not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise ValueError('SSH 端口无效')
    return ['ssh', '-T', '-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'ForwardAgent=no',
            '-o', 'ClearAllForwardings=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'UpdateHostKeys=no', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=20',
            '-o', 'IdentitiesOnly=yes', '-i', str(Path.home() / '.ssh/id_ed25519'),
            '-p', port, host]


def packet(files):
    data = freeze(files)
    digest = hashlib.sha256(data).hexdigest()
    version = dt.datetime.now(dt.timezone.utc).strftime('v%Y%m%d%H%M%S-') + digest[:12]
    return {'op': 'deploy', 'version': version, 'sha256': digest, 'files': json.loads(data)}


def receipt(raw, request):
    # Only export pre-defined, bounded, non-secret facts to the calling console.
    invalid = ValueError('无法核对远端回执。请先用 npm run nas:status 确认结果。')
    try:
        data = parse_json(raw) if len(raw) < 2048 else None
    except (ValueError, RecursionError):
        raise invalid from None
    if not isinstance(data, dict):
        raise invalid
    state = data.get('state')
    if state not in ('failed', 'ok', 'unchanged', 'ready', 'running', 'idle'):
        raise invalid
    clean = {'state': state}
    for field, rule in [('phase', '|'.join(PHASES)), ('code', '[a-z_]{1,48}'),
                        ('type', 'compose|standalone'), ('version', VERSION),
                        ('sha256', DIGEST), ('image', 'sha256:' + DIGEST)]:
        if field in data:
            if not isinstance(data[field], str) or not re.fullmatch(rule, data[field]):
                raise invalid
            clean[field] = data[field]
    if request['op'] == 'status' and state not in ('idle', 'ok', 'running', 'failed'):
        raise invalid
    if 'version' in clean and 'sha256' in clean and not clean['version'].endswith('-' + clean['sha256'][:12]):
        raise invalid
    if state == 'failed':
        if request['op'] == 'deploy' and any(clean[k] != request[k] for k in ('version','sha256') if k in clean):
            raise invalid
        return clean
    if state in ('ok', 'unchanged') and not {'image', 'version', 'sha256'} <= clean.keys():
        raise invalid
    if request['op'] == 'check' and (state != 'ready' or 'type' not in clean):
        raise invalid
    if request['op'] == 'deploy':
        if state not in ('ok', 'unchanged') or clean['sha256'] != request['sha256']:
            raise invalid
        if state == 'ok' and clean['version'] != request['version']:
            raise invalid
    return clean


def send(destination, program, request):
    payload = json.dumps(request, separators=(',', ':')).encode()
    if len(payload) > MAX_PACKET:
        raise ValueError('发布包超出限制')
    command = shlex.join(['/usr/bin/python3', '-I', '-B', '-c', BOOT,
                          str(len(program)), hashlib.sha256(program).hexdigest()])
    try:
        proc = subprocess.run([*destination, command], input=program + payload,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              timeout=5400 if request['op'] == 'deploy' else 120)
    except subprocess.TimeoutExpired:
        raise ValueError('等待飞牛超时，先用 npm run nas:status 检查，勿直接重试。') from None
    if proc.returncode:
        raise ValueError('SSH 会话或飞牛执行失败。请检查主机指纹、免交互登录和 Python 3.11。如已投递，先查 nas:status。')
    return receipt(proc.stdout, request)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['check', 'status', 'verify', 'deploy'])
    mode = parser.parse_args().mode
    if mode == 'verify':
        files = verify(REPO)
        print('本地验证通过', len(files), '个文件', packet(files)['sha256'])
        return 0
    destination, program = ssh_args(), helper()
    result = send(destination, program, {'op': 'status' if mode == 'status' else 'check'})
    if mode == 'deploy' and result['state'] == 'ready':
        request = packet(verify(REPO))
        if program != helper():
            raise ValueError('验证期间更新工具发生变化，请重新执行。')
        print('投递 Surge', request['version'], flush=True)
        result = send(destination, program, request)
    print(json.dumps(result, ensure_ascii=False))
    if result['state'] == 'failed':
        if result.get('phase') in PHASES[2:] or result.get('code') == 'recovery_needed':
            print('更新在停机阶段中断，请在飞牛核查容器和备份。请勿强制启动旧版本。', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError) as exc:
        print(str(exc) if isinstance(exc, ValueError) else '本地程序或文件不可用', file=sys.stderr)
        sys.exit(1)
