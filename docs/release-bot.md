# Surge 发布 Bot 运行手册

本手册供 Orca 的 Surge 发布 Bot 使用。只有所有者明确要求“发布 / 部署 / 发版”时才执行发布动作；不要自动重发已经存在的版本。

## 项目与路径

- 仓库：`/Users/fqc/project/Surge`
- Android 签名密钥：`~/.local/share/surge/signing/android-test-v1.p12`
- 签名口令文件：`~/.local/share/surge/signing/android-test-passphrase`（只读取，不打印、不写入日志）
- Obsidian 库插件目录：`/Users/fqc/Documents/ob/my/.obsidian/plugins/surge-sync/`
- 发布产物 NFS：`/Volumes/nfs/resources/Surge`
- NAS：`FQCAdmin@nas.tensorai.top`，端口 `9999`，私钥 `~/.ssh/id_ed25519`
- NAS 上的发布目录：`/fs/1000/nfs/resources/Surge`

## 1. 发布前检查与版本

1. 进入仓库，检查 `git status --short`、`git log --oneline -5`、`git fetch origin --tags`。不要把无关未提交改动混入发布。
2. 运行测试与插件检查：
   ```sh
   cd /Users/fqc/project/Surge
   npm test
   cd obsidian && npx tsc --noEmit && npm test && npm run build
   ```
3. 版本必须同时更新：
   - `web/updates.mjs` 的 `APP_VERSION`
   - `android/app/build.gradle` 的 `versionCode`（每次发布加 1）和 `versionName`
4. 不要复用已经发布过的 Git 标签或 Android 版本号。若目标版本已存在，提升 patch 版本。`v1.8.0` 曾在小米 14 上以 versionCode 15 安装过，因此后续使用了 `v1.8.1` / versionCode 16。
5. 提交并推送 `main`，创建对应标签（如 `v1.8.2`），等待 GitHub Actions 的 `Verify Surge` 通过。

## 2. GitHub 发布产物

已配置 `gh` 登录。构建签名 APK：

```sh
cd /Users/fqc/project/Surge
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="$JAVA_HOME/bin:$PATH"
BT="$ANDROID_HOME/build-tools/35.0.0"
VERSION="$(sed -n "s/export const APP_VERSION = '\([^']*\)'.*/\1/p" web/updates.mjs)"
npm run android:sync
(cd android && ./gradlew assembleRelease --no-daemon)
PASS="$(cat ~/.local/share/surge/signing/android-test-passphrase)"
"$BT/zipalign" -f -p 4 android/app/build/outputs/apk/release/app-release-unsigned.apk "dist/surge-aligned-v$VERSION.apk"
"$BT/apksigner" sign --ks ~/.local/share/surge/signing/android-test-v1.p12 --ks-type PKCS12 --ks-key-alias surge-android --ks-pass "pass:$PASS" --key-pass "pass:$PASS" --out "dist/surge-android-v$VERSION.apk" "dist/surge-aligned-v$VERSION.apk"
"$BT/zipalign" -c 4 "dist/surge-android-v$VERSION.apk"
"$JAVA_HOME/bin/java" -jar "$BT/lib/apksigner.jar" verify --verbose --print-certs "dist/surge-android-v$VERSION.apk"
"$BT/aapt2" dump badging "dist/surge-android-v$VERSION.apk" | grep -E "^package"
unzip -p "dist/surge-android-v$VERSION.apk" assets/public/app.mjs | shasum -a 256
shasum -a 256 web/app.mjs
```

签名证书 SHA-256 应为 `9acac77ddfd6bc6e545744b9eeb612a3c0b1a3700d0eea7f3baf80f968ff2345`，与旧版保持一致。

发布 GitHub Release：

```sh
cd /Users/fqc/project/Surge
shasum -a 256 "dist/surge-android-v$VERSION.apk"
gh release create "v$VERSION" "dist/surge-android-v$VERSION.apk" --title "Surge $VERSION" --notes-file /tmp/surge-release-notes.md
```

发布后确认 `gh release view "v$VERSION"` 的资产名为 `surge-android-v$VERSION.apk`，并等待 `Update release manifest` 工作流把 `release.json` 更新到该版本。

## 3. Obsidian 插件同步

每次发布前都执行 `cd obsidian && npm run build`，因为插件打包会带入 `web/core.mjs` 等共享代码。比较以下三个文件与插件目录中的文件：

- `obsidian/main.js`
- `obsidian/manifest.json`
- `obsidian/styles.css`

只有内容不同才覆盖 `/Users/fqc/Documents/ob/my/.obsidian/plugins/surge-sync/` 中对应文件；**绝不修改或删除 `data.json`**，也不要改动库里的其他笔记或 Git 状态。同步后用 `shasum -a 256` 对比确认。若没有变化，报告“Obsidian 插件无变动”。

## 4. Docker 镜像打包到 NFS

需要先启动 Docker Desktop 并确认 `docker info` 可用；若不可用先执行 `open -a Docker` 并等待其就绪。镜像版本按日期 `YYYY.MM.DD`（同一天已有产物会自动使用 `YYYY.MM.DD-HHMM`）。

```sh
cd /Users/fqc/project/Surge
node scripts/package-release.mjs
```

该脚本会：

1. 构建 `linux/amd64` 镜像 `surge-sync:<version>`；
2. 导出 `surge-sync-<version>-linux-amd64.tar` 到 `/Volumes/nfs/resources/Surge/`；
3. 用 `scripts/upgrade-docker.py` 生成 `surge-upgrade-<version>.py`，填入版本、镜像文件名和 SHA-256；
4. 写入 `SHA256SUMS-<version>.txt` 并校验产物。

不要覆盖已经存在的版本产物；脚本会拒绝并提示换版本。

## 5. 通过 SSH 更新飞牛上的 Surge 服务

先确认本机能看到 NFS 产物：

```sh
ls -la /Volumes/nfs/resources/Surge/surge-upgrade-<version>.py
ssh -o BatchMode=yes -p 9999 -i ~/.ssh/id_ed25519 FQCAdmin@nas.tensorai.top \
  'ls -la /fs/1000/nfs/resources/Surge/surge-upgrade-<version>.py'
```

执行升级：

```sh
cd /Users/fqc/project/Surge
node scripts/deploy-surge.mjs --version <version>
```

脚本会先通过 SSH 检查升级脚本和非交互式 sudo，然后运行 `sudo -n python3 ./surge-upgrade-<version>.py`，最后检查 `http://127.0.0.1:8787/api/health`。

**sudo 权限说明：** 当前 NAS 上的 `FQCAdmin` 没有免密 sudo，也没有加入 docker 组。如果 `deploy-surge.mjs` 报 SSH preflight 失败，不要尝试猜测或保存密码；直接报告阻塞，并请所有者在飞牛终端执行：

```sh
sudo python3 /fs/1000/nfs/resources/Surge/surge-upgrade-<version>.py
```

或者由所有者一次性配置只允许升级脚本的免密 sudo 后重试：

```sh
echo 'FQCAdmin ALL=(root) NOPASSWD: /usr/bin/python3 /fs/1000/nfs/resources/Surge/surge-upgrade-*.py' | sudo tee /etc/sudoers.d/surge-release
sudo chmod 440 /etc/sudoers.d/surge-release
```

升级脚本会自动备份 `/data` 到 `surge-backups/`，失败时不会自动重启旧容器。

## 6. 发布结果

完成后向所有者报告：

- GitHub Release 链接、标签、APK 文件名和 SHA-256；
- Android versionCode / versionName；
- Obsidian 三个文件是否同步及哈希；
- Docker 镜像版本、NFS 中的 tar / 升级脚本 / SHA256SUMS 路径；
- SSH 更新结果、健康检查响应和备份路径；若失败，说明在哪一步停止、未完成什么。
