"""Prepare a tested, bounded Surge runtime for the single-instance NAS updater."""
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile


# Shared by the publisher and the independently installed updater. A release
# carries runtime data only, never a Dockerfile, sudo command or update script.
ALLOWED = re.compile(
    r"(?:web|server)/[a-z][a-z0-9-]{0,63}\.mjs|"
    r"web/(?:index\.html|codex\.html|sw\.js|style\.css|workspace\.css|"
    r"manifest\.webmanifest|icon-(?:192|512|source)\.png)"
)
REQUIRED = frozenset({
    "server/index.mjs", "server/rekey.mjs", "web/index.html", "web/app.mjs",
    "web/sw.js", "web/style.css", "web/workspace.css", "web/manifest.webmanifest",
})
MAX_FILES = 128
MAX_FILE = 2 * 1024 * 1024
MAX_TOTAL = 8 * 1024 * 1024


def validate(files: dict[str, bytes]) -> None:
    if not isinstance(files, dict) or len(files) > MAX_FILES or not REQUIRED.issubset(files):
        raise ValueError("Surge 发布文件数量异常或缺少必要文件")
    total = 0
    for name, content in files.items():
        if not isinstance(name, str) or not ALLOWED.fullmatch(name):
            raise ValueError("发布包包含非运行时路径")
        if not isinstance(content, bytes) or not 0 < len(content) <= MAX_FILE:
            raise ValueError("发布文件为空、格式错误或超出限制")
        total += len(content)
        if total > MAX_TOTAL:
            raise ValueError("Surge 发布包总大小超出限制")


def snapshot(repo: Path) -> dict[str, bytes]:
    """Never follow a link or open an unlisted file, even during a local edit."""
    if repo.is_symlink():
        raise ValueError("发布目录不能是符号链接")
    files = {}
    total = 0
    for folder in ("server", "web"):
        try:
            directory = os.open(repo / folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except OSError as exc:
            raise ValueError("运行时目录缺失、不可访问或是符号链接") from exc
        try:
            for name in sorted(os.listdir(directory)):
                relative = folder + "/" + name
                info = os.stat(name, dir_fd=directory, follow_symlinks=False)
                if stat.S_ISLNK(info.st_mode):
                    raise ValueError("发布目录内不允许符号链接")
                if not ALLOWED.fullmatch(relative):
                    continue
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise ValueError("运行时路径必须是独立的普通文件")
                if len(files) >= MAX_FILES or not 0 < info.st_size <= MAX_FILE or total + info.st_size > MAX_TOTAL:
                    raise ValueError("发布目录中的文件数量或大小超出限制")
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
                with os.fdopen(fd, "rb") as file:
                    opened = os.fstat(fd)
                    if not os.path.samestat(info, opened) or opened.st_nlink != 1:
                        raise ValueError("读取发布包时文件已替换，请重新执行")
                    data = file.read(info.st_size + 1)
                    if len(data) != info.st_size or os.fstat(fd).st_mtime_ns != info.st_mtime_ns:
                        raise ValueError("读取发布包时内容发生变化，请重新执行")
                files[relative] = data
                total += len(data)
        finally:
            os.close(directory)
    validate(files)
    return files


def _environment(tmp: Path) -> dict[str, str]:
    # No inherited token, proxy, SSH agent, NODE_OPTIONS, user npmrc or browser profile.
    return {
        "PATH": os.environ.get("PATH", os.defpath),
        "HOME": str(tmp), "TMPDIR": str(tmp), "LANG": "en_US.UTF-8",
        "npm_config_offline": "true", "npm_config_update_notifier": "false",
        "npm_config_ignore_scripts": "true", "npm_config_globalconfig": str(tmp / "global.npmrc"),
        "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD": "1",
    }


def _browser_environment(repo: Path) -> dict[str, str]:
    home = Path.home()
    default = home / ("Library/Caches" if sys.platform == "darwin" else ".cache") / "ms-playwright"
    browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(default)
    options = {"PLAYWRIGHT_BROWSERS_PATH": browsers}
    configured = os.environ.get("SURGE_PLAYWRIGHT")
    if configured:
        return dict(options, SURGE_PLAYWRIGHT=configured)
    # Multiple Playwright versions can coexist in npm's cache. Pick one
    # matching an installed browser. Do not invoke npx or download a runtime.
    modules = [repo / "node_modules/playwright"]
    modules.extend(sorted((home / ".npm/_npx").glob("*/node_modules/playwright")))
    for module in modules:
        core = module.parent / "playwright-core"
        cache = core / ".local-browsers" if browsers == "0" else Path(browsers)
        try:
            entries = json.loads((core / "browsers.json").read_bytes())["browsers"]
            if (module / "package.json").is_file() and any(
                item["name"] in ("chromium", "chromium-headless-shell")
                and (cache / (item["name"].replace("-", "_") + "-" + item["revision"])).is_dir()
                for item in entries
            ):
                return dict(options, SURGE_PLAYWRIGHT=str(module))
        except (OSError, ValueError, TypeError, KeyError):
            continue
    raise ValueError("未找到匹配的本机 Playwright 和 Chromium，请指定已有 SURGE_PLAYWRIGHT")


def _run(label, args, cwd, env, timeout=300):
    print("检查 " + label, file=sys.stderr, flush=True)
    with subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                          stdout=sys.stderr, start_new_session=True) as proc:
        try:
            if proc.wait(timeout):
                raise ValueError(label + " 未通过，停止发布")
        except BaseException as exc:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            if isinstance(exc, subprocess.TimeoutExpired):
                raise ValueError(label + " 超时，停止发布") from exc
            raise


_SMOKE = """
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';

process.env.NODE_ENV = 'test';
process.env.SURGE_DATA_DIR = './synthetic-data';
const writer = process.env.SURGE_TOKEN = randomUUID();
const reader = process.env.SURGE_READ_TOKEN = randomUUID();
const { server } = await import('./server/index.mjs');
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
async function get(path, code, token, method='GET') {
  const headers = token ? {Authorization: 'Bearer ' + token} : {};
  const body = method === 'POST' ? JSON.stringify({ops:[]}) : undefined;
  const response = await fetch(base + path, {method, headers, body, redirect:'error'});
  assert.equal(response.status, code, method + ' ' + path);
  return response;
}
try {
  assert.equal((await (await get('/api/health', 200)).json()).ok, true);
  for (const name of ['', ...await readdir('web')]) {
    const file = await readFile('web/' + (name || 'index.html'));
    const result = await get('/' + name, 200);
    assert.ok(file.equals(Buffer.from(await result.arrayBuffer())), name);
  }
  await get('/api/ops', 401);
  await get('/api/ops', 401, reader, 'POST');
  assert.deepEqual((await (await get('/api/ops', 200, reader)).json()).ops, []);
  assert.equal((await (await get('/api/ops', 200, writer, 'POST')).json()).accepted, 0);
} finally {
  server.closeAllConnections();
  server.close();
}
"""


def verify(repo: Path) -> dict[str, bytes]:
    """Run the local gates, then return only the exact bytes that passed."""
    repo = repo.absolute()
    files = snapshot(repo)
    with tempfile.TemporaryDirectory(prefix="surge-verify-") as directory:
        tmp = Path(directory)
        env = _environment(tmp)
        browser_env = _browser_environment(repo)
        _run("Node", ["npm", "test"], repo, env)
        _run("Python", ["python3", "-B", "-m", "unittest", "discover",
                       "-s", "tests", "-p", "test_*.py"], repo, env)
        _run("Chromium", ["npm", "run", "test:web"], repo, {**env, **browser_env})
        # Start the real server against only the bytes going to the NAS.
        runtime = tmp / "runtime"
        for path, content in files.items():
            target = runtime / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        _run("服务端健康、静态资源与权限", ["node", "--input-type=module", "-e", _SMOKE],
             runtime, env, timeout=40)
    if snapshot(repo) != files:
        raise ValueError("测试期间运行文件发生变化，请重新执行发布")
    return files
