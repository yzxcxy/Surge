"""Release gates operate on synthetic data, never a live NAS or personal vault."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "nas_prepare", Path(__file__).parents[1] / "scripts/nas_prepare.py")
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


class PrepareTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.files = {path: b"source" for path in prepare.REQUIRED}
        self.files.update({"web/icon-512.png": b"icon", "web/a-1.mjs": b"module"})
        for name, content in self.files.items():
            self.write(name, content)

    def write(self, name, data):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def test_only_runtime_files_are_included(self):
        for name in (".env", "Dockerfile", "scripts/update.py", "server/.env", "web/.hidden.mjs",
                     "web/backup.pem", "web/app.mjs.old", "server/data/vault.mjs", "web/icon-0.png"):
            self.write(name, b"excluded")
        self.assertEqual(prepare.snapshot(self.repo), self.files)
        (self.repo / "web/index.html").unlink()
        with self.assertRaises(ValueError):
            prepare.snapshot(self.repo)

    def test_no_symlinks_hardlinks_or_devices(self):
        path = self.repo / "web/other.mjs"
        path.symlink_to(self.repo / "web/sw.js")
        with self.assertRaises(ValueError):
            prepare.snapshot(self.repo)
        path.unlink()
        os.link(self.repo / "server/index.mjs", path)
        with self.assertRaises(ValueError):
            prepare.snapshot(self.repo)
        path.unlink()
        os.mkfifo(path)
        with self.assertRaises(ValueError):
            prepare.snapshot(self.repo)
        path.unlink()
        (self.repo / "web").rename(self.repo / "moved")
        (self.repo / "web").symlink_to(self.repo / "moved", target_is_directory=True)
        with self.assertRaises(ValueError):
            prepare.snapshot(self.repo)

    def test_received_dictionary_can_only_contain_valid_bounded_paths(self):
        prepare.validate(self.files)
        for name in ("../web/index.html", "server/../web/app.mjs", "/web/app.mjs",
                     "web/foo/bar.mjs", "server/.env", "web/.ssh", "server/update.sh",
                     "web/a.mjs\n", "web/a.MJS", "web/中.mjs", "web/" + "a" * 65 + ".mjs", 1):
            with self.subTest(name=name), self.assertRaises(ValueError):
                prepare.validate({**self.files, name: b"bad"})
        for item in (b"", b"x" * (prepare.MAX_FILE + 1), "not bytes", None):
            with self.assertRaises(ValueError):
                prepare.validate({**self.files, "server/index.mjs": item})
        for invalid in (None, [], {}, {**self.files, **{
                f"web/a{i}.mjs": b"x" for i in range(prepare.MAX_FILES)}},
                dict.fromkeys(self.files, b"x" * prepare.MAX_FILE)):
            with self.assertRaises(ValueError):
                prepare.validate(invalid)
        with (self.repo / "web/app.mjs").open("wb") as file:
            file.truncate(prepare.MAX_FILE + 1)
        with self.assertRaises(ValueError):
            prepare.snapshot(self.repo)

    def test_cached_playwright_matches_local_browser(self):
        home = self.repo / "home"
        for revision in ("1111", "2222"):
            directory = "home/.npm/_npx/" + revision + "/node_modules/"
            self.write(directory + "playwright/package.json", b"{}")
            self.write(directory + "playwright-core/browsers.json", json.dumps({
                "browsers": [{"name": "chromium-headless-shell", "revision": revision}]
            }).encode())
        cache = home / "ms-playwright"
        with patch.object(Path, "home", return_value=home), patch.object(
                os, "environ", {"PLAYWRIGHT_BROWSERS_PATH": str(cache)}):
            with self.assertRaises(ValueError):
                prepare._browser_environment(self.repo)
            (cache / "chromium_headless_shell-2222").mkdir(parents=True)
            options = prepare._browser_environment(self.repo)
            self.assertIn("/2222/node_modules/playwright", options["SURGE_PLAYWRIGHT"])

    def test_verify_runs_all_steps_with_isolated_home_and_no_credentials(self):
        inherited = dict(SURGE_PLAYWRIGHT="/cache/playwright", SSH_AUTH_SOCK="fake",
                         SURGE_TOKEN="synthetic", SURGE_DATA_DIR="personal",
                         NODE_OPTIONS="unsafe", GITHUB_TOKEN="private", HOME="/personal")
        with patch.object(os, "environ", inherited), patch.object(prepare, "_run") as run:
            self.assertEqual(prepare.verify(self.repo), self.files)
        self.assertEqual([call.args[1][:2] for call in run.call_args_list],
                         [["npm", "test"], ["python3", "-B"], ["npm", "run"], ["node", "--input-type=module"]])
        for call in run.call_args_list:
            env = call.args[3]
            self.assertFalse(set(env) & {"SSH_AUTH_SOCK", "SURGE_TOKEN", "SURGE_DATA_DIR", "NODE_OPTIONS", "GITHUB_TOKEN"})
            self.assertNotEqual(env["HOME"], inherited["HOME"])
            self.assertFalse(Path(env["HOME"]).exists())
            self.assertEqual(env["npm_config_offline"], "true")
        self.assertEqual(run.call_args_list[2].args[3]["SURGE_PLAYWRIGHT"], "/cache/playwright")
        self.assertNotEqual(run.call_args_list[-1].args[2], self.repo)

    def test_verify_blocks_failed_tests_or_changed_snapshot(self):
        with patch.object(prepare, "_browser_environment", return_value={}):
            with patch.object(prepare, "_run", side_effect=ValueError("failed")) as run:
                with self.assertRaisesRegex(ValueError, "failed"):
                    prepare.verify(self.repo)
                run.assert_called_once()
            def edit(*args, **kwargs):
                self.write("web/sw.js", b"changed")
            with patch.object(prepare, "_run", side_effect=edit):
                with self.assertRaisesRegex(ValueError, "发生变化"):
                    prepare.verify(self.repo)
