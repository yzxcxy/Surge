"""Single-instance deploy protocol. All Docker calls and SSH sessions are mocked."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

scripts = Path(__file__).resolve().parents[1] / "scripts"
with patch.object(sys, "path", [str(scripts), *sys.path]):
    import nas_prepare as prepare
    import nas_receiver as receiver
    spec = importlib.util.spec_from_file_location("surge_nas", scripts / "surge-nas.py")
    client = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)


IMAGE = "sha256:" + "a" * 64
BASE = "sha256:" + "b" * 64
PRIVATE = "synthetic-private-marker"
TARGET = {"name": "surge", "compose": None, "data": "/volumes/" + PRIVATE, "image": BASE}
FILES = {name: b"runtime" for name in prepare.REQUIRED}


def packet(second=1, body=b"runtime"):
    request = client.packet({**FILES, "web/app.mjs": body})
    request["version"] = f"v202612260900{second:02d}-" + request["sha256"][:12]
    return request


def wire(data):
    return json.dumps(data).encode()


class ReceiverTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name) / ".surge-deploy"
        self.discover = self.mock("discover", return_value=TARGET.copy())
        self.deploy = self.mock("deploy", return_value=IMAGE)
        self.active = self.mock("validate_active")

    def mock(self, name, **kwargs):
        mock = patch.object(receiver.engine, name, **kwargs)
        self.addCleanup(mock.stop)
        return mock.start()

    def ask(self, request):
        reply = receiver.handle(self.home, wire(request))
        self.assertNotIn(PRIVATE, json.dumps(reply))
        return reply

    def test_check_and_status_are_read_only(self):
        self.assertEqual(self.ask({"op": "status"}), {"state": "idle"})
        self.discover.assert_not_called()
        self.assertEqual(self.ask({"op": "check"}), {"state": "ready", "type": "standalone"})
        self.discover.return_value["compose"] = {"project": "personal"}
        self.assertEqual(self.ask({"op": "check"}), {"state": "ready", "type": "compose"})
        self.assertFalse(self.home.exists())
        self.deploy.assert_not_called()

    def test_malformed_packets_cannot_reach_docker_or_create_state(self):
        request = packet()
        sha = request["sha256"]
        invalid = [
            b"{", b"[]", b'{"op":"status","op":"check"}', b'{"op":"status","cmd":"extra"}',
            wire({**request, "op": "run"}), wire({**request, "args": []}),
            wire({**request, "files": {}}), wire({**request, "files": []}),
            wire({**request, "files": {"web/index.html": "!"}}),
            wire({**request, "sha256": "0" * 64}),
            wire({**request, "version": "v20260230000000-" + sha[:12]}),
            wire({**request, "version": "v20260101120000-" + "0" * 12}),
        ]
        # Recompute the digest so only path validation can reject this packet.
        files = {**request["files"], "../update.py": "YWJj"}
        bad = hashlib.sha256(json.dumps(files, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        invalid.append(wire({**request, "version": request["version"][:16] + bad[:12],
                             "sha256": bad, "files": files}))
        for raw in invalid:
            with self.subTest(raw=raw[:40]):
                self.assertEqual(receiver.handle(self.home, raw),
                                 {"state": "failed", "code": "invalid_request"})
        with patch.object(receiver, "MAX_PACKET", len(wire(request)) - 1):
            self.assertEqual(self.ask(request)["code"], "invalid_request")
        self.assertFalse(self.home.exists())
        self.discover.assert_not_called()
        self.deploy.assert_not_called()

    def test_duplicate_checks_identity_and_health_without_reinstalling(self):
        stages = []
        def deploy(target, path, version, backups, phase):
            self.assertEqual(target, TARGET)
            self.assertEqual(backups, self.home / "backups")
            self.assertEqual({str(p.relative_to(path)): p.read_bytes()
                              for p in path.rglob("*") if p.is_file()}, FILES)
            for step in receiver.PHASES:
                phase(step)
                status = self.ask({"op": "status"})
                stages.append((status["state"], status["phase"]))
            return IMAGE
        self.deploy.side_effect = deploy
        first = self.ask(packet())
        self.assertEqual(first["state"], "ok")
        self.assertEqual(stages, [("running", step) for step in receiver.PHASES])
        self.assertEqual(self.home.stat().st_mode & 0o077, 0)
        staged = self.deploy.call_args.args[1]
        self.assertFalse(staged.exists())
        self.discover.return_value["image"] = IMAGE
        same = self.ask(packet(2))
        self.assertEqual(same, {**first, "state": "unchanged"})
        self.active.assert_called_once_with(TARGET, IMAGE, hashlib.sha256(FILES["web/index.html"]).hexdigest())
        self.active.side_effect = receiver.engine.EngineError("health_failed")
        self.assertEqual(self.ask(packet(3))["code"], "health_failed")
        self.assertEqual(self.ask(packet(1, b"conflict"))["code"], "stale_version")
        self.assertEqual(self.ask(packet(0, b"older"))["code"], "stale_version")
        self.deploy.assert_called_once()
        self.assertEqual(self.ask({"op": "status"}), first)

    def test_volume_name_or_compose_drift_blocks_updates(self):
        first = self.ask(packet())
        self.assertEqual(first["state"], "ok")
        for change in ({"name": "other"}, {"data": "/other"}, {"compose": {"project": "new"}}):
            # Target identity takes precedence even when the image changed as well.
            for image in (IMAGE, BASE):
                self.discover.return_value = {**TARGET, "image": image, **change}
                for query in ({"op": "check"}, packet(2, b"candidate")):
                    self.assertEqual(self.ask(query)["code"], "target_changed")
        self.assertEqual(self.ask({"op": "status"}), first)
        self.deploy.assert_called_once()

    def test_manual_image_change_blocks_checks_replay_and_new_deployments(self):
        original = packet()
        first = self.ask(original)
        self.assertEqual(first["image"], IMAGE)
        self.discover.return_value["image"] = IMAGE
        self.assertEqual(self.ask({"op": "check"}), {"state": "ready", "type": "standalone"})
        # Both an unrelated replacement and a manual rollback require intervention.
        for image in ("sha256:" + "c" * 64, BASE):
            self.discover.return_value["image"] = image
            for query in ({"op": "check"}, original, packet(2), packet(3, b"new")):
                with self.subTest(image=image, op=query["op"], version=query.get("version")):
                    self.assertEqual(self.ask(query), {"state": "failed", "code": "image_changed"})
            self.assertEqual(self.ask({"op": "status"}), first)
        self.deploy.assert_called_once()
        self.active.assert_not_called()

    def test_failed_preflight_preserves_identity_of_last_successful_image(self):
        self.assertEqual(self.ask(packet())["state"], "ok")
        self.discover.return_value["image"] = IMAGE
        def fail(target, path, version, backups, phase):
            phase("preflight")
            raise receiver.engine.EngineError("preflight_failed")
        self.deploy.side_effect = fail
        failed = self.ask(packet(2, b"candidate"))
        self.assertEqual(failed["phase"], "preflight")
        self.assertEqual(failed["code"], "preflight_failed")
        self.assertNotIn("previous_image", failed)
        self.assertEqual(self.ask({"op": "status"}), failed)
        self.assertEqual(self.ask({"op": "check"})["state"], "ready")
        self.discover.return_value["image"] = BASE
        for request in ({"op": "check"}, packet(3, b"retry")):
            self.assertEqual(self.ask(request)["code"], "image_changed")
        self.assertEqual(self.deploy.call_count, 2)

    def test_concurrent_update_and_unprotected_state_are_refused(self):
        self.home.mkdir(mode=0o700)
        with receiver.exclusive(self.home):
            self.assertEqual(self.ask(packet())["code"], "busy")
            self.assertEqual(self.ask({"op": "status"}), {"state": "idle"})
        self.home.chmod(0o755)
        for item in (packet(), {"op": "check"}, {"op": "status"}):
            self.assertEqual(self.ask(item)["code"], "insecure_state")
        self.discover.assert_not_called()
        self.deploy.assert_not_called()

    def test_failure_before_stop_is_redacted_and_newer_version_can_retry(self):
        def fail(target, path, version, backups, phase):
            phase("preflight")
            raise RuntimeError(PRIVATE)
        self.deploy.side_effect = fail
        failed = self.ask(packet())
        self.assertEqual(failed["state"], "failed")
        self.assertEqual(failed["code"], "operation_failed")
        self.assertEqual(self.ask({"op": "status"}), failed)
        self.deploy.side_effect = None
        self.assertEqual(self.ask(packet(2))["state"], "ok")

    def test_check_reports_recovery_needed_without_discovery_or_writes(self):
        self.home.mkdir(mode=0o700)
        path = self.home / "status.json"
        for state in ("failed", "running"):
            for phase in ("backup", "switch", "health", "cleanup"):
                with self.subTest(state=state, phase=phase):
                    prior = {"state": state, "phase": phase, "version": packet()["version"],
                             "sha256": packet()["sha256"]}
                    receiver.save(path, prior)
                    before = path.stat()
                    self.assertEqual(self.ask({"op": "check"}),
                                     {"state": "failed", "code": "recovery_needed"})
                    self.assertEqual(self.ask({"op": "status"}), prior)
                    self.assertEqual(path.stat().st_mtime_ns, before.st_mtime_ns)
                    self.assertEqual(list(self.home.iterdir()), [path])
        self.discover.assert_not_called()
        self.deploy.assert_not_called()

    def test_interrupted_or_failed_transition_requires_recovery(self):
        self.home.mkdir(mode=0o700)
        for state in ("failed", "running"):
            for phase in ("backup", "switch", "health", "cleanup"):
                prior = {"state": state, "phase": phase, "version": packet()["version"],
                         "sha256": packet()["sha256"]}
                receiver.save(self.home / "status.json", prior)
                self.assertEqual(self.ask(packet(2, b"new"))["code"], "recovery_needed")
                self.assertEqual(self.ask({"op": "status"}), prior)
        self.deploy.assert_not_called()
        self.discover.assert_not_called()


class ClientTests(unittest.TestCase):
    def test_cli_checks_before_verify_and_refuses_changed_helper(self):
        ready = {"state": "ready", "type": "standalone"}
        with patch.object(sys, "argv", ["surge-nas.py", "deploy"]), \
                patch.object(sys, "stdout", io.StringIO()), \
                patch.object(client, "ssh_args", return_value=["fake-transport"]), \
                patch.object(client, "helper", side_effect=[b"one", b"one", b"modified"]), \
                patch.object(client, "verify", return_value=FILES) as verify, \
                patch.object(client, "send", side_effect=[
                    {"state": "failed", "code": "target_changed"}, ready]) as send:
            self.assertEqual(client.main(), 1)
            verify.assert_not_called()
            with self.assertRaises(ValueError):
                client.main()
            verify.assert_called_once()
            self.assertEqual([call.args[2] for call in send.call_args_list], [{"op": "check"}] * 2)

    def test_transport_parameters_cannot_add_flags_or_prompt_for_credentials(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            settings = {"SURGE_NAS_HOST": "owner@nas.invalid", "SURGE_NAS_PORT": "2222"}
            with patch.object(client, "REPO", root), patch.object(Path, "home", return_value=root), \
                    patch.object(os, "environ", settings):
                args = client.ssh_args()
                self.assertEqual(args[-3:], ["-p", "2222", "owner@nas.invalid"])
                for option in ("BatchMode=yes", "StrictHostKeyChecking=yes", "ForwardAgent=no",
                               "ClearAllForwardings=yes"):
                    self.assertIn(option, args)
                for host, port in (("owner@nas.invalid", "0"), ("owner@nas.invalid", "65536"),
                                   ("-o@nas.invalid", "22"), ("owner@nas.invalid extra", "22")):
                    settings.update(SURGE_NAS_HOST=host, SURGE_NAS_PORT=port)
                    with self.assertRaises(ValueError):
                        client.ssh_args()

    def test_receipt_binds_digest_and_version_and_strips_extraneous_fields(self):
        request = packet(2)
        success = {"state": "ok", "image": IMAGE, "version": request["version"], "sha256": request["sha256"]}
        self.assertEqual(client.receipt(wire({**success, "log": PRIVATE}), request), success)
        previous = {**success, "state": "unchanged", "version": packet()["version"]}
        self.assertEqual(client.receipt(wire(previous), request), previous)
        busy = {"state": "failed", "code": "busy"}
        self.assertEqual(client.receipt(wire(busy), request), busy)
        for data in ({"state": "ready"}, {**success, "image": "not-an-id"},
                     {**success, "sha256": "0" * 64}, {**success, "version": previous["version"]},
                     {**previous, "version": packet(1, b"different")["version"]},
                     {**busy, "sha256": "0" * 64}, {**busy, "version": previous["version"]},
                     {**busy, "code": PRIVATE}, {**success, "phase": PRIVATE}):
            with self.subTest(data=data), self.assertRaises(ValueError):
                client.receipt(wire(data), request)
        for raw in (b"null", b'{"state":"idle","state":"idle"}', b"x" * 2048,
                    wire({"state": "ready", "type": "standalone"})):
            with self.assertRaises(ValueError):
                client.receipt(raw, {"op": "status"})

    def test_bad_transport_response_or_timeout_never_exposes_output(self):
        for result in (subprocess.CompletedProcess([], 1, PRIVATE.encode(), PRIVATE.encode()),
                       subprocess.CompletedProcess([], 0, PRIVATE.encode(), b""),
                       subprocess.TimeoutExpired(["ssh", PRIVATE], 10)):
            with patch.object(client.subprocess, "run", side_effect=[result]) as run:
                with self.assertRaises(ValueError) as error:
                    client.send(["fake-transport"], b"helper", {"op": "status"})
                self.assertNotIn(PRIVATE, str(error.exception))
                self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)

    def test_packed_receiver_status_in_private_subprocess(self):
        # Feed the exact bootstrap stream directly to our own Python. No SSH.
        program = client.helper()
        with zipfile.ZipFile(io.BytesIO(program)) as bundle:
            self.assertEqual(set(bundle.namelist()), set(client.MEMBERS))
            self.assertIsNone(bundle.testzip())
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            command = [sys.executable, "-I", "-B", "-c", client.BOOT, str(len(program)),
                       hashlib.sha256(program).hexdigest()]
            def status():
                result = subprocess.run(command, cwd=root, input=program + wire({"op": "status"}),
                                        env={"HOME": folder, "TMPDIR": folder, "PATH": os.defpath},
                                        capture_output=True, check=True, timeout=20)
                return client.receipt(result.stdout, {"op": "status"})
            self.assertEqual(status(), {"state": "idle"})
            self.assertEqual(list(root.iterdir()), [])
            home = root / ".surge-deploy"
            home.mkdir(mode=0o700)
            report = {"state": "ok", "version": packet()["version"], "image": IMAGE,
                      "sha256": packet()["sha256"], "phase": "cleanup"}
            receiver.save(home / "status.json", report)
            self.assertEqual(status(), report)
            self.assertEqual([p.name for p in home.iterdir()], ["status.json"])
