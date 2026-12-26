"""Local, single-instance Docker engine for the authenticated NAS updater.

Only the enrolled server process receives its existing environment. The build
uses the original unconfigured image, and the probe gets disposable data.
"""
from __future__ import annotations

import copy
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import time


# The standalone upgrade script is shipped in the zipapp with a Python name.
_legacy = Path(__file__).with_name("upgrade-docker.py")
if _legacy.is_file():
    _spec = importlib.util.spec_from_file_location("upgrade_docker", _legacy)
    upgrade = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(upgrade)
else:
    import upgrade_docker as upgrade


class EngineError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


_VERSION = r"v[0-9]{14}-[0-9a-f]{12}"
_DIGEST = r"sha256:[0-9a-f]{64}"
_NAME = r"[A-Za-z0-9][A-Za-z0-9_.-]*"
_PROJECT = "com.docker.compose."
_ATTEMPT = "org.surge.upgrade-attempt"
# Some fnOS containers inherit this exact mapping. Never create a device
# declaration or grant additional capabilities when recreating a container.
_FNOS_FUSE = [{"PathOnHost": "/dev/fuse", "PathInContainer": "/dev/fuse",
               "CgroupPermissions": "rwm"}]


def _docker(*args, stdin=None, stdout=subprocess.PIPE, timeout=90):
    # Docker errors can include credentials or arbitrary container output.
    result = subprocess.run(["docker", *args], stdin=stdin or subprocess.DEVNULL,
                            stdout=stdout, stderr=subprocess.DEVNULL, timeout=timeout)
    if result.returncode:
        raise RuntimeError("docker_failed")
    return (result.stdout or b"").decode().strip()


def _local():
    try:
        host = os.getenv("DOCKER_HOST")
        if not host or os.getenv("DOCKER_CONTEXT"):
            host = json.loads(_docker("context", "inspect", "--format",
                                      "{{json .Endpoints.docker.Host}}"))
        if not host.startswith("unix:///") or (os.getenv("DOCKER_CONTEXT")
                                                and os.getenv("DOCKER_HOST")):
            raise EngineError("unsupported_docker_host")
        if _docker("version", "--format", "{{.Server.Os}}") != "linux":
            raise EngineError("unsupported_docker_host")
    except EngineError:
        raise
    except Exception:
        raise EngineError("docker_unavailable") from None


def _inspect(name):
    return json.loads(_docker("container", "inspect", name))[0]


def _tag_id(tag):
    return _docker("image", "inspect", "--format", "{{.Id}}", tag)


def _compose(info, mount):
    """Allow the stock one-service Compose project with a local build tag.

    Preserve project labels, aliases and the exact named volume. Do not parse
    or execute a project YAML file or its .env under the updater's account.
    """
    labels = info["Config"].get("Labels") or {}
    project = labels.get(_PROJECT + "project")
    if not project:
        if any(key.startswith(_PROJECT) for key in labels):
            raise EngineError("unsupported_compose")
        return None
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project):
        raise EngineError("unsupported_compose")
    service = labels.get(_PROJECT + "service")
    tag = project + "-surge"
    # Accept only Compose v2's ordinary locally built, single-replica service.
    if (service != "surge" or labels.get(_PROJECT + "container-number") != "1"
            or labels.get(_PROJECT + "oneoff", "").lower() != "false"
            or labels.get(_PROJECT + "image") != info["Image"]
            or not labels.get(_PROJECT + "config-hash")
            or mount.get("Name") != project + "_surge_data"
            or set(info["NetworkSettings"]["Networks"]) != {project + "_default"}
            or info["Config"]["Image"] not in (tag, tag + ":latest", info["Image"])
            or _tag_id(tag) != info["Image"]):
        raise EngineError("unsupported_compose")
    ids = _docker("ps", "-aq", "--no-trunc", "--filter", "label=" + _PROJECT + "project=" + project,
                  "--filter", "label=" + _PROJECT + "service=surge").split()
    if ids != [info["Id"]]:
        raise EngineError("unsupported_compose")
    return {"project": project, "service": service, "tag": tag}


def _resolve(container):
    if container is not None and (not isinstance(container, str) or not re.fullmatch(_NAME, container)):
        raise EngineError("target_missing")
    candidates = []
    running = {}
    for cid in _docker("ps", "-q", "--no-trunc").split():
        mounts = json.loads(_docker("container", "inspect", "--format", "{{json .Mounts}}", cid)) or []
        running[cid] = mounts
        if not any(m["Destination"] == "/data" for m in mounts):
            continue
        if container is not None and cid != container:
            if _docker("container", "inspect", "--format", "{{.Name}}", cid) != "/" + container:
                continue
        info = _inspect(cid)
        config = info["Config"]
        if any(e.startswith("SURGE_TOKEN=") for e in config.get("Env") or []):
            candidates.append(info)
    if len(candidates) != 1:
        raise EngineError("target_ambiguous" if candidates else "target_missing")
    old = candidates[0]
    config, host = old["Config"], old["HostConfig"]
    env = dict(e.split("=", 1) for e in config["Env"] if "=" in e)
    if (len(old["Mounts"]) != 1 or not old["State"]["Running"]
            or config.get("Cmd") != ["node", "server/index.mjs"]
            or not re.fullmatch(r"/app|/surge-" + _VERSION, config.get("WorkingDir", ""))
            or config.get("User") not in ("node", "1000", "1000:1000")
            or config.get("Entrypoint") not in (None, [], ["docker-entrypoint.sh"])
            or host.get("Devices") not in (None, [], _FNOS_FUSE)
            or any(host.get(key) for key in ("Privileged", "CapAdd", "DeviceRequests",
                    "DeviceCgroupRules", "GroupAdd", "Tmpfs", "PublishAllPorts", "PidMode", "UTSMode"))
            or (host.get("IpcMode") or "") not in ("", "private", "none")
            or host.get("NetworkMode") == "host"
            or any(opt not in ("no-new-privileges", "no-new-privileges:true")
                   for opt in host.get("SecurityOpt") or [])
            or len(env.get("SURGE_TOKEN", "")) < 24 or env.get("SURGE_DATA_DIR", "/data") != "/data"
            or not re.fullmatch(_DIGEST, old["Image"])):
        raise EngineError("unsupported_container")
    mount = old["Mounts"][0]
    if (mount["Destination"] != "/data" or mount["Type"] not in ("bind", "volume")
            or not mount["RW"] or not mount.get("Source") or mount["Source"] == "/"
            or "docker.sock" in mount["Source"] or mount.get("Driver", "local") not in ("", "local")):
        raise EngineError("unsupported_container")
    if any(m.get("Source") == mount["Source"] for cid, mounts in running.items()
           if cid != old["Id"] for m in mounts):
        raise EngineError("shared_data")
    try:
        host, networks = upgrade.copy_host_config(copy.deepcopy(old))
    except Exception:
        raise EngineError("unsupported_container") from None
    target = {"name": old["Name"].lstrip("/"), "image": old["Image"],
              "data": mount["Source"], "compose": _compose(old, mount)}
    return target, old, host, networks


def _base(image):
    if not re.fullmatch(_DIGEST, image):
        raise EngineError("base_unavailable")
    try:
        info = json.loads(_docker("image", "inspect", image))[0]
    except Exception:
        raise EngineError("base_unavailable") from None
    config = info["Config"]
    if (info["Id"] != image or config.get("User") not in ("node", "1000", "1000:1000")
            or config.get("Cmd") != ["node", "server/index.mjs"]
            or config.get("Volumes") or any(e.startswith(("SURGE_TOKEN=", "SURGE_READ_TOKEN="))
                                            for e in config.get("Env") or [])):
        raise EngineError("unsupported_image")


def discover(container=None):
    _local()
    try:
        target = _resolve(container)[0]
        _base(target["image"])
        return target
    except EngineError:
        raise
    except Exception:
        raise EngineError("discovery_failed") from None


def _file(info):
    if not (info.isdir() or info.isfile()):
        raise EngineError("invalid_source")
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mode = 0o755 if info.isdir() else 0o644
    return info


def _build(base, source, version):
    # Pin the initial baseline before retiring its first container. New images
    # always descend directly from this ID, never from a previous release.
    _docker("image", "tag", base, "surge-nas:base-" + base[7:])
    work = "surge-" + version
    build = _docker("create", "--pull=never", "--network=none", base)
    try:
        with tempfile.TemporaryFile(dir=source.parent) as stream:
            with tarfile.open(fileobj=stream, mode="w") as archive:
                root = tarfile.TarInfo(work)
                root.type = tarfile.DIRTYPE
                archive.addfile(_file(root))
                for folder in ("server", "web"):
                    archive.add(source / folder, work + "/" + folder, filter=_file)
            stream.seek(0)
            _docker("cp", "-", build + ":/", stdin=stream)
        image = _docker("commit", "--change", "WORKDIR /" + work,
                        build, "surge-nas:" + version, timeout=240)
        if not re.fullmatch(_DIGEST, image):
            raise EngineError("build_failed")
        return image
    finally:
        _docker("rm", "-f", build)


_PROBE = """
const fs = require('fs');
const url = 'http://127.0.0.1:' + (process.env.PORT || 8787);
(async () => {
  const read = path => fetch(url + path, {signal:AbortSignal.timeout(2000), redirect:'error'});
  const [h,i,r] = await Promise.all(['/api/health','/api/info','/'].map(read));
  if (!h.ok || !i.ok || !r.ok || (await h.json()).ok !== true) process.exit(1);
  const info = await i.json();
  if (info.protocol !== 1) process.exit(1);
  const hash = require('crypto').createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex');
  if (process.argv[1] === 'runtime') {
    const denied = await read('/api/ops');
    if (denied.status !== 401) process.exit(1);
    await denied.body?.cancel();
    for (const name of fs.readdirSync('web')) {
      const file = await read('/' + encodeURIComponent(name));
      if (!file.ok || !fs.readFileSync('web/' + name).equals(Buffer.from(await file.arrayBuffer()))) process.exit(1);
    }
  }
  console.log(JSON.stringify([info.salt,hash,info.previousSalts || []]));
})().catch(() => process.exit(1));
"""


def _probe(container, digest=None, previous=None):
    for _ in range(30):
        try:
            mode = "runtime" if digest else "health"
            salt, index, history = json.loads(_docker("exec", container, "node", "-e", _PROBE, mode, timeout=8))
            if re.fullmatch(r"[A-Za-z0-9_-]{22}", salt) and (not digest or index == digest):
                if previous and previous != salt and (not isinstance(history, list) or previous not in history):
                    raise EngineError("vault_changed")
                return salt
        except EngineError:
            raise
        except Exception:
            pass
        time.sleep(1)
    raise RuntimeError("unhealthy")


def check_lineage(container, backups):
    # A recreated bind mount can have the same path but a different library.
    # Normal passphrase changes preserve earlier vault identities in /api/info.
    archive = max(backups.glob("surge-data-*.tar.gz"), default=None)
    if archive is None:
        return
    try:
        with tarfile.open(archive, "r|gz") as tar:
            for item in tar:
                name = item.name.removeprefix("./")
                if not item.isfile() or name not in ("salt", "current.json") or item.size > 1024 * 1024:
                    continue
                raw = tar.extractfile(item).read()
                previous = json.loads(raw)["salt"] if name == "current.json" else raw.decode().strip()
                if re.fullmatch(r"[A-Za-z0-9_-]{22}", previous):
                    _probe(container, previous=previous)
                    return
    except EngineError:
        raise
    except Exception:
        pass
    raise EngineError("vault_unverified")


def validate_active(target, image, digest=None):
    """A queued update can only be skipped if its running container still matches."""
    _local()
    try:
        current, active, _, _ = _resolve(target["name"])
        if current != {**target, "image": image}:
            raise EngineError("target_changed")
        _probe(active["Id"], digest)
    except EngineError:
        raise
    except Exception:
        raise EngineError("health_failed") from None


def _preflight(image, digest):
    cid = _docker("create", "--pull=never", "--network=none", "--read-only",
                  "--cap-drop=ALL", "--security-opt=no-new-privileges",
                  "--tmpfs=/data:rw,nosuid,noexec,nodev,mode=1777,size=32m",
                  "-e", "SURGE_TOKEN=" + secrets.token_hex(24), image)
    try:
        _docker("start", cid)
        _probe(cid, digest)
    finally:
        _docker("rm", "-f", cid)


# Use the pinned baseline without the running service's environment. Names and
# content never leave the volume reader, only pairs of fixed-size digests do.
_VOLUME_MANIFEST = r"""
const fs = require('node:fs'), { createHash } = require('node:crypto');
const buf = Buffer.allocUnsafe(1024 * 1024), rows = [];
function scan(prefix) {
  for (const entry of fs.readdirSync('/data/' + prefix, {withFileTypes:true})) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) scan(name + '/');
    if (!entry.isFile()) continue;
    const fd = fs.openSync('/data/' + name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const hash = createHash('sha256');
      let length;
      while ((length = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(buf.subarray(0, length));
      }
      rows.push([createHash('sha256').update(name).digest('hex'), hash.digest('hex')]);
    } finally {
      fs.closeSync(fd);
    }
  }
}
scan('');
process.stdout.write(JSON.stringify(rows));
"""


def _volume_manifest(base, old_id):
    rows = json.loads(_docker("run", "--pull=never", "--rm", "--network=none", "--read-only",
                              "--user", "0", "--volumes-from", old_id + ":ro",
                              "--entrypoint", "node", base, "-e", _VOLUME_MANIFEST, timeout=3600))
    manifest = dict(rows)
    if not manifest or len(manifest) != len(rows):
        raise EngineError("backup_mismatch")
    return manifest


def _name_id(name):
    return hashlib.sha256(name.encode("utf-8", errors="surrogateescape")).hexdigest()


def _verify_backup(path, salt, manifest=None):
    # A reset changes the active directory via current.json. Verify the active
    # files in the complete snapshot and force gzip to check its trailer.
    found, archived = set(), {}
    active = "vault-" + salt + "/"
    with gzip.open(path, "rb") as source, tarfile.open(fileobj=source, mode="r|") as tar:
        for member in tar:
            name = member.name.removeprefix("./")
            if member.isdir() and name in ("blobs", active + "blobs"):
                found.add(name)
            if not member.isfile() and not member.islnk():
                continue
            if name in ("ops.jsonl", active + "ops.jsonl"):
                found.add(name)
            # Read each entry at most once. Only the tiny metadata fields
            # need to be buffered, even for multi-gigabyte operation logs.
            metadata = None
            if name in ("current.json", "salt", active + "salt"):
                if not member.isfile() or member.size > (1024 * 1024 if name == "current.json" else 128):
                    raise EngineError("backup_failed")
                with tar.extractfile(member) as f:
                    metadata = f.read()
                if name == "current.json":
                    if json.loads(metadata)["salt"] != salt:
                        raise EngineError("backup_failed")
                    found.add(name)
                elif metadata.decode().strip() == salt:
                    found.add(name)
            if manifest is not None:
                key = _name_id(name)
                if key in archived:
                    raise EngineError("backup_mismatch")
                if member.islnk():
                    # A previous log recovery may have left two hard links.
                    digest = archived.get(_name_id(member.linkname.removeprefix("./")))
                elif metadata is not None:
                    digest = hashlib.sha256(metadata).hexdigest()
                else:
                    with tar.extractfile(member) as f:
                        digest = hashlib.file_digest(f, "sha256").hexdigest()
                if not digest or digest != manifest.get(key):
                    raise EngineError("backup_mismatch")
                archived[key] = digest
        while source.read(1024 * 1024):
            pass
    if manifest is not None and len(archived) != len(manifest):
        raise EngineError("backup_mismatch")
    prefix = active if "current.json" in found else ""
    if not all(prefix + key in found for key in ("salt", "ops.jsonl", "blobs")):
        raise EngineError("backup_failed")


def _capacity(old_id, backups, copies):
    # Refuse a full filesystem before changing restart policy or stopping writes.
    kib = int(_docker("exec", old_id, "du", "-sk", "/data", timeout=300).split()[0])
    if kib < 0 or shutil.disk_usage(backups).free < kib * 1280 * copies + 128 * 1024 * 1024:
        raise EngineError("backup_space")


def _backup(base, old_id, path, salt):
    part = path.with_suffix(".part")
    with part.open("xb") as out:
        os.fchmod(out.fileno(), 0o600)
        _docker("run", "--pull=never", "--rm", "--network=none", "--read-only",
                "--user", "0", "--volumes-from", old_id + ":ro", "--entrypoint", "tar",
                base, "-czf", "-", "-C", "/data", ".", stdout=out, timeout=3600)
        os.fsync(out.fileno())
    # An online rehearsal may change during the walk. Only the stopped copy
    # can be matched byte-for-byte against a second read of the entire volume.
    manifest = None if path.name.startswith("online-") else _volume_manifest(base, old_id)
    _verify_backup(part, salt, manifest)
    os.link(part, path)
    part.unlink()
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _switch(old, host, networks, config, image, version, target, digest, salt, phase):
    name = target["name"]
    old_id = old["Id"]
    policy = host.get("RestartPolicy") or {}
    restart = policy.get("Name") or "no"
    if restart == "on-failure" and policy.get("MaximumRetryCount"):
        restart += ":" + str(policy["MaximumRetryCount"])
    host["RestartPolicy"] = {"Name": "no"}
    config.update(Image=image, WorkingDir="/surge-" + version, HostConfig=host)
    marker = secrets.token_hex(16)
    labels = dict(config.get("Labels") or {})
    labels[_ATTEMPT] = marker
    if target["compose"]:
        labels[_PROJECT + "image"] = image
    config["Labels"] = labels
    if networks:
        config["NetworkingConfig"] = {"EndpointsConfig": networks}
    _docker("rename", old_id, name + "-surge-rollback-" + marker)
    new_id = None
    try:
        new_id = upgrade.api_create(name, config)
        created = _inspect(new_id)
        if (created["Image"] != image or len(created["Mounts"]) != 1
                or created["Mounts"][0]["Source"] != target["data"]
                or created["Mounts"][0]["Destination"] != "/data"
                or not created["Mounts"][0]["RW"]):
            raise EngineError("mount_changed")
        _docker("start", new_id)
        phase("health")
        if _probe(new_id, digest) != salt:
            raise EngineError("vault_changed")
        if target["compose"]:
            _docker("image", "tag", image, target["compose"]["tag"])
        _docker("update", "--restart=" + restart, new_id)
    except BaseException:
        # A socket timeout can hide a successful create. Only retire a container
        # created by this very attempt. The previous server must stay stopped.
        try:
            if not new_id:
                candidate = _inspect(name)
                if candidate["Config"]["Labels"].get(_ATTEMPT) == marker:
                    new_id = candidate["Id"]
            if new_id:
                _docker("update", "--restart=no", new_id)
                _docker("rm", "-f", new_id)
        finally:
            _docker("rename", old_id, name)
        raise
    phase("cleanup")
    _docker("rm", old_id)


def deploy(target, source, version, backups, phase):
    stage = "preflight"
    def report(value):
        nonlocal stage
        stage = value
        phase(value)

    try:
        _local()
        if not re.fullmatch(_VERSION, version):
            raise EngineError("invalid_version")
        _base(target["image"])
        current, old, host, networks = _resolve(target["name"])
        if {**current, "image": target["image"]} != target:
            raise EngineError("target_changed")
        backups.mkdir(mode=0o700, exist_ok=True, parents=True)
        if backups.is_symlink() or backups.stat().st_mode & 0o077:
            raise EngineError("unsafe_backup_directory")
        path = backups / ("surge-data-" + version + ".tar.gz")
        if path.exists() or path.with_suffix(".part").exists():
            raise EngineError("backup_exists")
        report("build")
        digest = hashlib.sha256((source / "web" / "index.html").read_bytes()).hexdigest()
        image = _build(target["image"], source, version)
        report("preflight")
        _preflight(image, digest)
        salt = _probe(old["Id"])
        # Rehearse the real backup before the first outage. This additional
        # live copy never replaces the stopped, consistent snapshot below.
        first = not any(backups.glob("surge-data-*.tar.gz"))
        _capacity(old["Id"], backups, 2 if first else 1)
        if first:
            _backup(target["image"], old["Id"], backups / ("online-" + version + ".tar.gz"), salt)
        check, active, _, _ = _resolve(target["name"])
        if check != current or active["Id"] != old["Id"]:
            raise EngineError("target_changed")
        report("backup")
        _docker("update", "--restart=no", old["Id"])
        _docker("stop", "-t", "15", old["Id"])
        _backup(target["image"], old["Id"], path, salt)
        report("switch")
        _switch(old, host, networks, old["Config"].copy(), image, version, target, digest, salt, report)
        return image
    except EngineError:
        raise
    except Exception:
        raise EngineError(stage + "_failed") from None
