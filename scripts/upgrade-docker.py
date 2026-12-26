#!/usr/bin/env python3
"""Import the bundled Surge image and upgrade one local Docker container safely."""
import argparse
import datetime
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import signal
import subprocess
import sys
import time
import urllib.parse

VERSION = '2026.12.01'
IMAGE = 'surge-sync:' + VERSION
ARCHIVE = 'surge-sync-' + VERSION + '-linux-amd64.tar'
SHA256 = 'fceed616b13ce1a0bff0bdf600ac4c37bf39b9e5ea1d8ab7f68d7b036fdfc87c'
ROOT = Path(__file__).resolve().parent


def docker(*args, check=True, **kwargs):
    result = subprocess.run(['docker', *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False, **kwargs)
    if check and result.returncode:
        raise RuntimeError(result.stderr.decode(errors='replace').strip() or 'Docker 命令执行失败')
    return result


def inspect(name):
    return json.loads(docker('inspect', name).stdout)[0]


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__('localhost', timeout=30)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


def api_create(name, body):
    host = os.environ.get('DOCKER_HOST')
    if not host:
        host = json.loads(docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}').stdout)
    if not host.startswith('unix://'):
        raise RuntimeError('此脚本仅支持本机 Unix socket Docker；请在飞牛本机执行。')
    version = docker('version', '--format', '{{.Server.APIVersion}}').stdout.decode().strip()
    conn = UnixHTTP(host[len('unix://'):])
    encoded = json.dumps(body).encode()
    try:
        conn.request('POST', '/v' + version + '/containers/create?name=' + urllib.parse.quote(name, safe=''), encoded,
                     {'Content-Type': 'application/json'})
        response = conn.getresponse()
        data = response.read()
        if response.status != 201:
            try:
                message = json.loads(data).get('message', 'Docker 创建容器失败')
            except (ValueError, UnicodeDecodeError):
                message = 'Docker 创建容器失败'
            raise RuntimeError(message)
        return json.loads(data)['Id']
    finally:
        conn.close()


def copy_host_config(info):
    host = info['HostConfig']
    if host.get('AutoRemove'):
        raise RuntimeError('旧容器启用了自动删除，停止时可能删除匿名数据卷，已停止操作。')
    if host.get('VolumesFrom') or str(host.get('NetworkMode', '')).startswith('container:'):
        raise RuntimeError('旧容器使用了共享容器卷或网络，此配置需要手动迁移。')
    networks = info.get('NetworkSettings', {}).get('Networks') or {}
    if len(networks) > 1:
        raise RuntimeError('旧容器连接了多个网络，此配置需要手动迁移。')
    binds = host.get('Binds') or []
    declared = {part.split(':')[1] for part in binds if len(part.split(':')) >= 2}
    declared.update(m.get('Target') for m in host.get('Mounts') or [])
    declared.update((host.get('Tmpfs') or {}).keys())
    # Anonymous volumes do not appear in HostConfig.Binds; bind the old volume
    # explicitly so Docker cannot silently create an empty replacement.
    for mount in info.get('Mounts') or []:
        target = mount.get('Destination')
        if target in declared or mount.get('Type') == 'tmpfs':
            continue
        source = mount.get('Name') if mount.get('Type') == 'volume' else mount.get('Source')
        if not source or not target or ':' in source or ':' in target:
            raise RuntimeError('无法安全保留原容器的存储映射，请手动迁移。')
        binds.append(source + ':' + target + (':rw' if mount.get('RW') else ':ro'))
    host['Binds'] = binds
    networking = {}
    for name, settings in networks.items():
        if name in ('bridge', 'host', 'none'):
            continue
        old_name = info['Name'].lstrip('/')
        aliases = [a for a in (settings.get('Aliases') or []) if a not in (old_name, info['Id'][:12], info['Id'])]
        endpoint = {}
        if aliases:
            endpoint['Aliases'] = aliases
        for field in ('IPAMConfig', 'DriverOpts'):
            if settings.get(field):
                endpoint[field] = settings[field]
        networking[name] = endpoint
    return host, networking


def backup(old, destination):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(destination.parent, 0o700)
    fd = os.open(str(destination), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(fd, 'wb') as target:
            proc = subprocess.run(['docker', 'run', '--rm', '--network', 'none', '--user', '0', '--volumes-from', old,
                                   '--entrypoint', 'tar', IMAGE, '-czf', '-', '-C', '/data', '.'],
                                  stdout=target, stderr=subprocess.PIPE)
        if proc.returncode:
            raise RuntimeError('备份失败：' + proc.stderr.decode(errors='replace').strip())
        # Test decompression and the archive directory without exposing contents.
        import tarfile
        with tarfile.open(destination, 'r:gz') as archive:
            for member in archive:
                if member.isfile():
                    source = archive.extractfile(member)
                    while source.read(1024 * 1024):
                        pass
    except Exception:
        destination.unlink(missing_ok=True)
        raise


def healthy(name):
    script = "const h=require('http');let r=h.get('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health',x=>{let s='';x.on('data',d=>s+=d);x.on('end',()=>{try{process.exit(x.statusCode===200&&JSON.parse(s).ok===true?0:1)}catch{process.exit(1)}})});r.on('error',()=>process.exit(1));r.setTimeout(1500,()=>r.destroy());"
    for _ in range(30):
        if docker('exec', name, 'node', '-e', script, check=False).returncode == 0:
            return True
        time.sleep(1)
    return False


def cleanup_retired(active, containers):
    """Remove only stopped upgrade leftovers belonging to this server's data mount."""
    prefix = active['Name'].lstrip('/') + '-surge-rollback-'
    source = next(m['Source'] for m in active['Mounts'] if m.get('Destination') == '/data')
    for item in containers:
        if item['Id'] == active['Id'] or item.get('State', {}).get('Running'):
            continue
        if not item['Name'].lstrip('/').startswith(prefix):
            continue
        if not any(m.get('Destination') == '/data' and m.get('Source') == source for m in item.get('Mounts') or []):
            continue
        docker('update', '--restart=no', item['Id'])
        docker('rm', item['Id'])  # No -v: preserve all persistent volumes.
        print('已删除遗留旧容器：' + item['Name'].lstrip('/'), flush=True)


def main():
    parser = argparse.ArgumentParser(description='备份并升级现有 Surge Docker 容器。')
    parser.add_argument('--container', help='多个 Surge 容器时，指定需要升级的容器名称或 ID')
    args = parser.parse_args()
    if os.geteuid() != 0:
        print('提示：如 Docker 权限不足，请在飞牛终端用 sudo python3 运行此脚本。')
    platform = docker('version', '--format', '{{.Server.Os}}/{{.Server.Arch}}').stdout.decode().strip()
    if platform != 'linux/amd64':
        raise RuntimeError('镜像仅支持 linux/amd64；当前 Docker 为 ' + platform)
    path = ROOT / ARCHIVE
    if not path.is_file():
        raise RuntimeError('找不到与脚本放在同一目录的镜像：' + str(path))
    print('正在校验镜像文件…', flush=True)
    digest = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != SHA256:
        raise RuntimeError('镜像文件校验失败，未更改现有容器。')
    ids = docker('ps', '-aq', '--no-trunc').stdout.decode().split()
    all_containers = [inspect(item) for item in ids]
    candidates = [c for c in all_containers if c.get('State', {}).get('Running')
                  and '-surge-rollback-' not in c['Name']
                  and any(e.startswith('SURGE_TOKEN=') for e in c['Config'].get('Env') or [])
                  and any(m.get('Destination') == '/data' for m in c.get('Mounts') or [])]
    if args.container:
        target = inspect(args.container)
        candidates = [c for c in candidates if c['Id'] == target['Id']]
    if len(candidates) != 1:
        names = ', '.join(c['Name'].lstrip('/') for c in candidates) or '无'
        raise RuntimeError('需要恰好一个运行中的 Surge 容器；找到：' + names + '。请使用 --container 指定容器，或参考手动更新说明。')
    old = candidates[0]
    name = old['Name'].lstrip('/')
    old_id = old['Id']
    if (old['Config'].get('Labels') or {}).get('com.docker.compose.project'):
        raise RuntimeError('检测到 Compose 管理的容器；请通过原 Compose 项目升级，避免重复创建或启动旧容器。')
    data_mount = next(m for m in old['Mounts'] if m.get('Destination') == '/data')
    if not data_mount.get('RW') or data_mount.get('Type') not in ('volume', 'bind'):
        raise RuntimeError('旧容器 /data 不是可写持久化卷或目录，已停止操作。')
    env = dict(item.split('=', 1) for item in old['Config'].get('Env') or [] if '=' in item)
    if env.get('SURGE_DATA_DIR', '/data') != '/data' or not env.get('SURGE_TOKEN'):
        raise RuntimeError('旧容器的数据目录或令牌配置不符合预期，已停止操作。')
    for other in all_containers:
        if other['Id'] == old_id or not other.get('State', {}).get('Running'):
            continue
        if any(m.get('Source') == data_mount.get('Source') for m in other.get('Mounts') or []):
            raise RuntimeError('其他运行中的容器也挂载了同一数据目录，已停止操作。')
    # Validate configuration and daemon endpoint before stopping the original.
    host, networks = copy_host_config(old)
    docker_host = os.environ.get('DOCKER_HOST') or json.loads(docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}').stdout)
    if not docker_host.startswith('unix://'):
        raise RuntimeError('此脚本仅支持在飞牛本机使用 Docker Unix socket。')
    print('正在导入镜像…', flush=True)
    docker('load', '-i', str(path))
    existing = docker('image', 'inspect', IMAGE, '--format', '{{.Id}}')
    if existing.stdout.decode().strip() == old['Image']:
        if not healthy(old_id):
            raise RuntimeError('当前容器健康检查失败，未清理旧容器。')
        cleanup_retired(old, all_containers)
        print('容器已使用 ' + IMAGE + '，健康检查通过，旧容器清理完成。')
        return
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    rollback_name = name + '-surge-rollback-' + stamp
    backup_path = ROOT / 'surge-backups' / ('surge-data-' + stamp + '.tar.gz')
    new_id = None
    create_attempted = False
    marker = old_id[:12] + '-' + stamp
    renamed = False
    stopped = False
    try:
        print('停止旧容器并备份 /data；备份期间请勿关闭终端…', flush=True)
        # Disable restart before stopping, including the failure/interruption path.
        # Never restore this policy or start the old container automatically.
        docker('update', '--restart=no', old_id)
        docker('stop', '-t', '15', old_id)
        stopped = True
        backup(old_id, backup_path)
        print('数据备份完成：' + str(backup_path), flush=True)
        docker('rename', old_id, rollback_name)
        renamed = True
        config = old['Config'].copy()
        config['Image'] = IMAGE
        # The offline image always uses /app, including when the previous
        # container used a version-specific SSH deployment directory.
        config['WorkingDir'] = '/app'
        config['Labels'] = dict(config.get('Labels') or {})
        config['Labels']['org.surge.upgrade-attempt'] = marker
        config['HostConfig'] = host
        if networks:
            config['NetworkingConfig'] = {'EndpointsConfig': networks}
        create_attempted = True
        new_id = api_create(name, config)
        docker('start', new_id)
        if not healthy(new_id):
            raise RuntimeError('新容器健康检查未通过。')
    except BaseException:
        if create_attempted and not new_id:
            maybe = docker('inspect', name, check=False)
            if maybe.returncode == 0:
                candidate = json.loads(maybe.stdout)[0]
                if (candidate['Config'].get('Labels') or {}).get('org.surge.upgrade-attempt') == marker:
                    new_id = candidate['Id']
        if new_id:
            docker('update', '--restart=no', new_id, check=False)
            docker('rm', '-f', new_id, check=False)
        if renamed and docker('rename', old_id, name, check=False).returncode == 0:
            renamed = False
        if stopped:
            print('升级失败；旧容器保持停止且禁止自动重启，未启动旧版本：' +
                  (rollback_name if renamed else name) + '。请检查错误后重试或手动处理。', file=sys.stderr)
            if backup_path.is_file():
                print('数据备份：' + str(backup_path), file=sys.stderr)
        raise
    # Cleanup is outside the upgrade failure path: never tear down a healthy new
    # server merely because removing an old container fails.
    print('升级成功：' + name + ' -> ' + IMAGE)
    docker('rm', old_id)  # No -v: the new server continues using the same data.
    cleanup_retired(old, all_containers)
    print('旧容器已删除；数据卷及文件备份保留：' + str(backup_path))


def stop_requested(signum, frame):
    raise RuntimeError('收到终止信号')


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop_requested)
    signal.signal(signal.SIGHUP, stop_requested)
    try:
        main()
    except (Exception, KeyboardInterrupt) as exc:
        print('未完成：' + str(exc), file=sys.stderr)
        sys.exit(1)
