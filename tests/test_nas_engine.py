"""Single-server update tests. No Docker daemon, real credentials or NAS needed."""
import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("nas_engine", Path(__file__).parents[1] / "scripts/nas_engine.py")
engine = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engine)

VERSION = "v20261226235959-abcdef123456"
BASE = "sha256:" + "1" * 64
NEW = "sha256:" + "2" * 64
SALT = "s" * 22
TOKEN = "fake-token-never-in-the-result"
DATA = "/var/lib/docker/volumes/personal_surge_data/_data"
HTML = b"<html>new files</html>"
DIGEST = hashlib.sha256(HTML).hexdigest()


def vault(rotated=False):
    members = {"salt": SALT, "ops.jsonl": "", "blobs/": None}
    if rotated:
        members = {"vault-" + SALT + "/" + key: value for key, value in members.items()}
        members.update({"current.json": json.dumps({"salt": SALT}), "salt": "old",
                        "ops.jsonl": "", "blobs/": None})
    return members


def manifest(members):
    def digest(value):
        return hashlib.sha256(value.encode()).hexdigest()
    return {digest(name): digest(text) for name, text in members.items() if text is not None}


def snapshot(rotated=False, missing=None, extras=None, hardlink=None, duplicate=None):
    stream = io.BytesIO()
    members = {**vault(rotated), **(extras or {})}
    with tarfile.open(fileobj=stream, mode="w:gz") as tar:
        for name, text in members.items():
            if name == missing:
                continue
            item = tarfile.TarInfo("./" + name)
            if name == hardlink:
                item.type = tarfile.LNKTYPE
                item.linkname = "./ops.jsonl"
                tar.addfile(item)
            elif text is None:
                item.type = tarfile.DIRTYPE
                tar.addfile(item)
            else:
                item.size = len(text.encode())
                tar.addfile(item, io.BytesIO(text.encode()))
                if name == duplicate:
                    tar.addfile(item, io.BytesIO(text.encode()))
    return stream.getvalue()


class EngineTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.files = self.base / "private"
        (self.files / "server").mkdir(parents=True)
        (self.files / "web").mkdir()
        (self.files / "server/index.mjs").write_bytes(b"new runtime")
        (self.files / "web/index.html").write_bytes(HTML)
        (self.files / "web/index.html").chmod(0o600)
        self.backups = self.base / "backups"
        self.info = {
            "Id": "old", "Name": "/surge", "Image": BASE, "State": {"Running": True},
            "Config": {"Cmd": ["node", "server/index.mjs"], "WorkingDir": "/app",
                       "Env": ["SURGE_TOKEN=" + TOKEN, "PORT=8787"], "User": "node",
                       "Labels": {}, "Image": "surge-sync:old", "Entrypoint": ["docker-entrypoint.sh"]},
            "Mounts": [{"Type": "volume", "Name": "personal_surge_data",
                        "Source": DATA, "Destination": "/data", "RW": True}],
            "HostConfig": {"RestartPolicy": {"Name": "unless-stopped"},
                           "PortBindings": {"8787/tcp": [{"HostPort": "8787"}]}},
            "NetworkSettings": {"Networks": {"bridge": {}}}
        }
        self.commands, self.phases = [], []
        self.active = [self.info]
        self.created = None
        self.fail = ""
        self.probes = []
        self.backup_bytes = snapshot()
        self.manifest = manifest(vault())
        self.images = {BASE}
        self.start_patch(engine.os, "getenv", return_value=None)
        self.start_patch(engine, "_docker", side_effect=self.docker)
        self.start_patch(engine.upgrade, "api_create", side_effect=self.create)
        self.start_patch(engine.time, "sleep")
        self.start_patch(engine.subprocess, "run", side_effect=AssertionError("unexpected process"))

    def start_patch(self, obj, name, **kwargs):
        mock = patch.object(obj, name, **kwargs)
        self.addCleanup(mock.stop)
        return mock.start()

    def create(self, name, config):
        self.assertEqual(name, "surge")
        if self.fail == "create":
            raise RuntimeError(TOKEN)
        self.created = copy.deepcopy(config)
        return "new"

    def docker(self, *args, **kwargs):
        self.commands.append(args)
        if args[:2] == ("context", "inspect"):
            return '"unix:///var/run/docker.sock"'
        if args[0] == "version":
            return "linux"
        if args[0] == "ps":
            return " ".join(x["Id"] for x in self.active)
        if args[:2] == ("container", "inspect"):
            if args[-1] == "new":
                obj = copy.deepcopy(self.info)
                obj["Image"], obj["Id"] = NEW, "new"
                if self.fail == "mount":
                    obj["Mounts"][0]["Source"] = "/unexpected"
                return json.dumps([obj])
            record = next(x for x in self.active if x["Id"] == args[-1])
            if args[2] == "--format":
                return record["Name"] if args[3] == "{{.Name}}" else json.dumps(record["Mounts"])
            return json.dumps([record])
        if args[:2] == ("image", "inspect"):
            if "--format" in args:
                return self.info["Image"]
            if args[-1] not in self.images:
                raise RuntimeError(TOKEN)
            return json.dumps([{"Id": args[-1], "Config": {
                "User": "node", "Cmd": ["node", "server/index.mjs"]}}])
        if args[0] == "create":
            self.assertIn("--pull=never", args)
            self.assertIn("--network=none", args)
            if "--read-only" in args:
                self.assertNotIn(TOKEN, str(args))
                self.assertNotIn("--volumes-from", args)
                return "probe"
            self.assertEqual(args[-1], BASE)
            return "build"
        if args[0] == "cp":
            with tarfile.open(fileobj=kwargs["stdin"], mode="r:") as tar:
                for file in tar:
                    self.assertEqual(file.mode, 0o755 if file.isdir() else 0o644)
                self.assertEqual(tar.extractfile("surge-" + VERSION + "/web/index.html").read(), HTML)
            return ""
        if args[0] == "commit":
            if self.fail == "commit":
                raise RuntimeError(TOKEN)
            self.assertIn("WORKDIR /surge-" + VERSION, args)
            return NEW
        if args[0] == "exec":
            if args[2] == "du":
                return "1000000000000 /data" if self.fail == "space" else "20 /data"
            self.probes.append(args[1])
            if self.fail == args[1]:
                raise RuntimeError(TOKEN)
            return json.dumps([SALT, DIGEST, []])
        if args[0] == "run":
            self.assertEqual(args[args.index("--volumes-from") + 1], "old:ro")
            self.assertIn(BASE, args)
            self.assertIn("--pull=never", args)
            self.assertIn("--network=none", args)
            self.assertIn("--read-only", args)
            if args[args.index("--entrypoint") + 1] == "node":
                self.assertIn(("stop", "-t", "15", "old"), self.commands)
                self.assertEqual(args[-1], engine._VOLUME_MANIFEST)
                if self.fail == "manifest":
                    raise RuntimeError(TOKEN)
                return json.dumps(list(self.manifest.items()))
            kwargs["stdout"].write(self.backup_bytes)
        if self.fail == "cleanup" and args == ("rm", "old"):
            raise RuntimeError(TOKEN)
        return ""

    def apply(self, target=None):
        return engine.deploy(target or engine.discover(), self.files, VERSION, self.backups,
                             self.phases.append)

    def test_local_update_keeps_secrets_private_and_restores_only_new_policy(self):
        target = engine.discover("surge")
        self.assertEqual(target, {"name": "surge", "image": BASE, "data": DATA, "compose": None})
        self.assertEqual(self.apply(target), NEW)
        self.assertEqual(self.phases, ["build", "preflight", "backup", "switch", "health", "cleanup"])
        self.assertEqual(self.created["Image"], NEW)
        self.assertEqual(self.created["Env"], self.info["Config"]["Env"])
        self.assertEqual(self.created["WorkingDir"], "/surge-" + VERSION)
        host = self.created["HostConfig"]
        self.assertNotIn("Devices", host)
        self.assertEqual(host["Binds"], ["personal_surge_data:/data:rw"])
        self.assertEqual(host["PortBindings"], self.info["HostConfig"]["PortBindings"])
        self.assertEqual(host["RestartPolicy"]["Name"], "no")
        self.assertNotIn(TOKEN, str(self.commands))
        self.assertEqual(self.probes, ["probe", "old", "new"])
        self.assertIn(("rm", "-f", "build"), self.commands)
        self.assertIn(("rm", "-f", "probe"), self.commands)
        self.assertIn(("image", "tag", BASE, "surge-nas:base-" + BASE[7:]), self.commands)
        self.assertLess(self.commands.index(("update", "--restart=unless-stopped", "new")),
                        self.commands.index(("rm", "old")))
        self.assertNotIn(("start", "old"), self.commands)
        self.assertLess(next(i for i, c in enumerate(self.commands) if c[0] == 'run'),
                        self.commands.index(('stop', '-t', '15', 'old')))
        self.assertEqual(len(list(self.backups.glob('online-*.tar.gz'))), 1)
        self.assertEqual(sum(engine._VOLUME_MANIFEST in c for c in self.commands), 1)
        backup, = self.backups.glob("surge-data-*.tar.gz")
        self.assertEqual(backup.read_bytes(), self.backup_bytes)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)

    def test_fnos_preserves_its_exact_existing_fuse_mapping_only(self):
        fuse = {"PathOnHost": "/dev/fuse", "PathInContainer": "/dev/fuse",
                "CgroupPermissions": "rwm"}
        self.info["HostConfig"]["Devices"] = [fuse]
        self.assertEqual(self.apply(), NEW)
        self.assertEqual(self.created["HostConfig"]["Devices"], [fuse])
        self.assertNotIn("CapAdd", self.created["HostConfig"])
        for devices in ([{**fuse, "PathOnHost": "/dev/sda"}],
                        [{**fuse, "PathInContainer": "/dev/sda"}],
                        [{**fuse, "CgroupPermissions": "rw"}],
                        [{**fuse, "Extra": True}], [fuse, fuse]):
            self.info["HostConfig"]["Devices"] = devices
            with self.assertRaisesRegex(engine.EngineError, "unsupported_container"):
                engine.discover()

    def test_discovery_rejects_privilege_and_extra_mounts(self):
        original = copy.deepcopy(self.info)
        for field, changes in [
            ("HostConfig", {"Privileged": True}), ("HostConfig", {"PidMode": "host"}),
            ("HostConfig", {"NetworkMode": "host"}), ("HostConfig", {"AutoRemove": True}),
            ("HostConfig", {"SecurityOpt": ["seccomp=unconfined"]}),
            ("HostConfig", {"CapAdd": ["SYS_ADMIN"]}), ("Config", {"User": "root"}),
            ("Config", {"Cmd": ["node", "other.mjs"]}), ("Config", {"Entrypoint": ["sh"]}),
        ]:
            with self.subTest(changes=changes):
                self.info[field] = {**original[field], **changes}
                with self.assertRaisesRegex(engine.EngineError, "unsupported_container"):
                    engine.discover()
                self.info[field] = copy.deepcopy(original[field])
        self.info["Mounts"].append({"Destination": "/var/run/docker.sock"})
        with self.assertRaisesRegex(engine.EngineError, "unsupported_container"):
            engine.discover()
        self.assertFalse(any(c[0] == "stop" for c in self.commands))

    def test_only_local_and_single_owner(self):
        with patch.object(engine.os, "getenv", side_effect=lambda k: "tcp://example" if k == "DOCKER_HOST" else None):
            with self.assertRaisesRegex(engine.EngineError, "unsupported_docker_host"):
                engine.discover()
        with patch.object(engine, "_docker", side_effect=PermissionError(TOKEN)):
            with self.assertRaisesRegex(engine.EngineError, "^docker_unavailable$"):
                engine.discover()
        self.active.append({**self.info, "Id": "other", "Name": "/different"})
        with self.assertRaisesRegex(engine.EngineError, "target_ambiguous"):
            engine.discover()
        with self.assertRaisesRegex(engine.EngineError, "shared_data"):
            engine.discover("surge")
        with self.assertRaisesRegex(engine.EngineError, "target_missing"):
            engine.discover("no-such")

    def test_standard_compose_and_refusal_for_unrelated_services(self):
        labels = {"com.docker.compose." + key: value for key, value in
                  {"project": "personal", "service": "surge", "container-number": "1",
                   "oneoff": "False", "image": BASE, "config-hash": "original"}.items()}
        self.info["Config"].update(Labels=labels, Image="personal-surge")
        self.info["NetworkSettings"]["Networks"] = {"personal_default": {"Aliases": ["surge"]}}
        target = engine.discover()
        self.assertEqual(target["compose"]["tag"], "personal-surge")
        self.apply(target)
        self.assertEqual(self.created["Labels"]["com.docker.compose.image"], NEW)
        self.assertIn("personal_default", self.created["NetworkingConfig"]["EndpointsConfig"])
        self.assertEqual(self.created["Labels"]["com.docker.compose.config-hash"], "original")
        self.assertIn(("image", "tag", NEW, "personal-surge"), self.commands)
        labels["com.docker.compose.service"] = "other"
        with self.assertRaisesRegex(engine.EngineError, "unsupported_compose"):
            engine.discover()

    def test_deploy_pins_baseline_across_versions_and_validates_active(self):
        target = engine.discover()
        self.info["Image"] = NEW
        self.info["Config"]["WorkingDir"] = "/surge-v20261225012345-123456abcdef"
        self.assertIsNone(engine.validate_active(target, NEW, DIGEST))
        with self.assertRaisesRegex(engine.EngineError, "target_changed"):
            engine.validate_active(target, BASE, DIGEST)
        with self.assertRaisesRegex(engine.EngineError, "health_failed"):
            engine.validate_active(target, NEW, "other")
        self.assertEqual(self.apply(target), NEW)
        self.images.clear()
        with self.assertRaisesRegex(engine.EngineError, "base_unavailable"):
            self.apply(target)

    def test_refuse_replaced_volume_or_new_docker_owner_before_stop(self):
        target = engine.discover()
        self.info["Mounts"][0]["Source"] = "/other"
        with self.assertRaisesRegex(engine.EngineError, "target_changed"):
            self.apply(target)
        self.assertFalse(any(c[0] == "stop" for c in self.commands))

    def test_probe_and_build_failures_leave_old_container_untouched(self):
        for self.fail, code in [("commit", "build_failed"), ("probe", "preflight_failed")]:
            with self.assertRaisesRegex(engine.EngineError, "^" + code + "$"):
                self.apply()
        self.assertIn(("rm", "-f", "probe"), self.commands)
        self.assertFalse(any(c[0] == "stop" for c in self.commands))

    def test_insufficient_space_keeps_current_instance_running(self):
        self.fail = 'space'
        with self.assertRaisesRegex(engine.EngineError, "backup_space"):
            self.apply()
        self.assertFalse(any(cmd[0] in ("update", "stop") for cmd in self.commands))

    def test_restore_to_same_mount_requires_known_library_or_passphrase_rotation(self):
        self.backups.mkdir()
        saved = self.backups / ("surge-data-" + VERSION + ".tar.gz")
        saved.write_bytes(snapshot())
        engine.check_lineage("old", self.backups)
        with patch.object(engine, "_docker", return_value=json.dumps(["x" * 22, DIGEST, [SALT]])):
            engine.check_lineage("old", self.backups)
        with patch.object(engine, "_docker", return_value=json.dumps(["x" * 22, DIGEST, []])):
            with self.assertRaisesRegex(engine.EngineError, "vault_changed"):
                engine.check_lineage("old", self.backups)
        saved.write_bytes(b"damaged")
        with self.assertRaisesRegex(engine.EngineError, "vault_unverified"):
            engine.check_lineage("old", self.backups)

    def test_interrupted_health_probe_removes_unverified_new_instance(self):
        with patch.object(engine, "_probe", side_effect=[SALT, SALT, KeyboardInterrupt()]):
            with self.assertRaises(KeyboardInterrupt):
                self.apply()
        self.assertIn(("rm", "-f", "new"), self.commands)
        self.assertNotIn(("start", "old"), self.commands)
        self.assertNotIn(("rm", "old"), self.commands)

    def test_backup_validates_active_vault_and_complete_stream(self):
        archive = self.base / "test.gz"
        archive.write_bytes(snapshot(rotated=True))
        engine._verify_backup(archive, SALT)
        archive.write_bytes(snapshot(rotated=True, missing="vault-" + SALT + "/ops.jsonl"))
        with self.assertRaisesRegex(engine.EngineError, "backup_failed"):
            engine._verify_backup(archive, SALT)
        self.backup_bytes = snapshot()[:-6]
        with self.assertRaisesRegex(engine.EngineError, "preflight_failed"):
            self.apply()
        self.assertIsNone(self.created)
        self.assertNotIn(("start", "old"), self.commands)
        self.assertFalse(list(self.backups.glob("*.tar.gz")))

    def test_stopped_copy_checks_archived_and_active_vaults_and_recovery_links(self):
        prefix = "vault-" + SALT + "/"
        extras = {"blobs/previous": "old data", prefix + "blobs/attachment": "a" * 1_100_000,
                  "ops.jsonl.recovery.bak": "", ".rekey-staging/暂存": "测试"}
        self.backup_bytes = snapshot(True, extras=extras, hardlink="ops.jsonl.recovery.bak")
        self.manifest = manifest({**vault(True), **extras})
        self.assertEqual(self.apply(), NEW)
        self.assertEqual(len(list(self.backups.glob("surge-data-*.tar.gz"))), 1)

    def test_unverified_copy_never_enters_switch_or_becomes_final_backup(self):
        self.manifest = manifest({**vault(True), "blobs/file": "data"})
        for case, extras in [
                ("missing", {}), ("renamed", {"blobs/other": "data"}),
                ("tampered", {"blobs/file": "xxxx"}),
                ("extra", {"blobs/file": "data", "extra": ""}),
                ("stale", {"blobs/file": "data", "salt": "changed"}),
                ("duplicate", {"blobs/file": "data"})]:
            with self.subTest(case=case):
                self.backup_bytes = snapshot(True, extras=extras,
                                             duplicate="blobs/file" if case == "duplicate" else None)
                self.backups = self.base / case
                with self.assertRaisesRegex(engine.EngineError, "^backup_mismatch$"):
                    self.apply()
                self.assertTrue(list(self.backups.glob("online-*.tar.gz")))
                self.assertFalse(list(self.backups.glob("surge-data-*.tar.gz")))
        self.assertNotIn("switch", self.phases)
        self.assertIsNone(self.created)

    def test_source_scan_failure_is_reported_without_volume_details(self):
        self.fail = "manifest"
        with self.assertRaisesRegex(engine.EngineError, "^backup_failed$"):
            self.apply()
        self.assertNotIn("switch", self.phases)
        self.assertFalse(list(self.backups.glob("surge-data-*.tar.gz")))

    def test_wrong_mount_or_health_cannot_restart_old_or_remove_data(self):
        for self.fail, expected in [("create", "switch_failed"), ("mount", "mount_changed"),
                                    ("new", "health_failed")]:
            self.backups = self.base / self.fail
            self.commands.clear()
            with self.assertRaisesRegex(engine.EngineError, "^" + expected + "$"):
                self.apply()
            self.assertNotIn(("start", "old"), self.commands)
            self.assertNotIn(("rm", "old"), self.commands)
            self.assertTrue(list(self.backups.glob("*.tar.gz")))
            self.assertFalse(any("-v" in c for c in self.commands))
            if self.fail != "create":
                self.assertIn(("rm", "-f", "new"), self.commands)
            if self.fail == "mount":
                self.assertNotIn(("start", "new"), self.commands)

    def test_failed_cleanup_never_tears_down_healthy_replacement(self):
        self.fail = "cleanup"
        with self.assertRaisesRegex(engine.EngineError, "cleanup_failed"):
            self.apply()
        self.assertIn(("start", "new"), self.commands)
        self.assertNotIn(("rm", "-f", "new"), self.commands)


if __name__ == "__main__":
    unittest.main()
