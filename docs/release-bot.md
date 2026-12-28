# Surge 发布 Bot 运行手册

本手册供 Orca 的 Surge 发布 Bot 使用。只有所有者明确要求“发布 / 部署 / 发版”时才执行发布动作；不要自动重发已经存在的版本。

## 发布范围

只要求更新已有飞牛时，使用[飞牛更新手册](fnos.md)中的 `npm run nas:deploy` 和 `npm run nas:status`，无需另发 Android、Git 标签或 GitHub Release。完整版本发布再执行下列步骤。所有者已授权 SSH 更新的实例使用同一条更新命令，不重复执行离线脚本。

## 项目与路径

- 仓库使用当前 Git 工作区。
- Android 签名文件使用机主的本地受保护目录，见下方命令。不得输出口令。
- Obsidian 路径由机主在本机指定为 `SURGE_PLUGIN_DIR`，只同步已确认的插件目录。
- 离线包目标使用 `scripts/package-release.mjs` 中的默认共享目录，或用 `--dest` 指定已挂载的目录。

## 1. 发布前检查与版本

1. 进入仓库，检查 `git status --short`、`git log --oneline -5`、`git fetch origin --tags`。不要把无关未提交改动混入发布。
2. 运行测试与插件检查：
   ```sh
   npm test
   cd obsidian && ./node_modules/.bin/tsc --noEmit && npm test && npm run build
   ```
3. 版本必须同时更新：
   - `web/updates.mjs` 的 `APP_VERSION`
   - `android/app/build.gradle` 的 `versionCode`（每次发布加 1）和 `versionName`
   - `macos/Info.plist` 的 `CFBundleShortVersionString` 和 `CFBundleVersion`，分别与版本名和版本号对齐
4. 不要复用已经发布过的 Git 标签或 Android 版本号。若目标版本已存在，提升 patch 版本。`v1.8.0` 曾在小米 14 上以 versionCode 15 安装过，因此后续使用了 `v1.8.1` / versionCode 16。
5. 提交并推送 `main`，创建对应标签（如 `v1.8.2`），等待 GitHub Actions 的 `Verify Surge` 通过。

## 2. GitHub 发布产物

已配置 `gh` 登录。构建签名 APK：

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="$JAVA_HOME/bin:$PATH"
BT="$ANDROID_HOME/build-tools/35.0.0"
VERSION="$(sed -n "s/export const APP_VERSION = '\([^']*\)'.*/\1/p" web/updates.mjs)"
npm run android:sync
(cd android && ./gradlew assembleRelease --no-daemon)
"$BT/zipalign" -f -p 4 android/app/build/outputs/apk/release/app-release-unsigned.apk "dist/surge-aligned-v$VERSION.apk"
"$BT/apksigner" sign --ks ~/.local/share/surge/signing/android-test-v1.p12 --ks-type PKCS12 --ks-key-alias surge-android --ks-pass "file:$HOME/.local/share/surge/signing/android-test-passphrase" --out "dist/surge-android-v$VERSION.apk" "dist/surge-aligned-v$VERSION.apk"
"$BT/zipalign" -c 4 "dist/surge-android-v$VERSION.apk"
"$JAVA_HOME/bin/java" -jar "$BT/lib/apksigner.jar" verify --verbose --print-certs "dist/surge-android-v$VERSION.apk"
"$BT/aapt2" dump badging "dist/surge-android-v$VERSION.apk" | grep -E "^package"
unzip -p "dist/surge-android-v$VERSION.apk" assets/public/app.mjs | shasum -a 256
shasum -a 256 web/app.mjs
```

签名证书 SHA-256 应为 `9acac77ddfd6bc6e545744b9eeb612a3c0b1a3700d0eea7f3baf80f968ff2345`，与旧版保持一致。

同时发布 Mac 预览版时，在 Mac 上执行[构建与验证](macos.md#构建与验证)，解压并复查两种架构的签名。没有 Developer ID 和 Apple 公证时，文件名与发布说明须标明预览版，说明系统可能阻止打开。不要打包测试目录或本机存储。

```sh
npm run test:mac && npm run mac:build
MAC_ZIP="surge-macos-v$VERSION-universal-preview.zip"
cp "dist/macos/Surge Notes.zip" "dist/$MAC_ZIP"
CHECK_DIR=$(mktemp -d)
ditto -x -k "dist/$MAC_ZIP" "$CHECK_DIR"
codesign --verify --strict --deep --all-architectures "$CHECK_DIR/Surge Notes.app"
xcrun lipo -archs "$CHECK_DIR/Surge Notes.app/Contents/MacOS/SurgeNotes"
(cd dist && shasum -a 256 "$MAC_ZIP" "surge-android-v$VERSION.apk" > "SHA256SUMS-v$VERSION.txt")
gh release create "v$VERSION" "dist/surge-android-v$VERSION.apk" "dist/$MAC_ZIP" "dist/SHA256SUMS-v$VERSION.txt" --verify-tag --draft --title "Surge $VERSION" --notes-file /tmp/surge-release-notes.md
```

核对草稿的版本、附件名和 SHA-256，确认标签的检查通过后运行 `gh release edit "v$VERSION" --draft=false --latest`。只发布 Android 时省略 Mac 的相关步骤、附件与校验项。

发布后确认 `gh release view "v$VERSION"` 的资产名为 `surge-android-v$VERSION.apk`，并等待 `Update release manifest` 工作流把 `release.json` 更新到该版本。

## 3. Obsidian 插件同步

每次发布前都执行 `cd obsidian && npm run build`，因为插件打包会带入 `web/core.mjs` 等共享代码。比较以下三个文件与插件目录中的文件：

- `obsidian/main.js`
- `obsidian/manifest.json`
- `obsidian/styles.css`

只有内容不同才覆盖 `$SURGE_PLUGIN_DIR/` 中对应文件；**绝不修改或删除 `data.json`**，也不要改动库里的其他笔记或 Git 状态。同步后用 `shasum -a 256` 对比确认。若没有变化，报告“Obsidian 插件无变动”。

## 4. Docker 镜像打包到 NFS

需要先启动 Docker Desktop 并确认 `docker info` 可用；若不可用先执行 `open -a Docker` 并等待其就绪。镜像版本按日期 `YYYY.MM.DD`（同一天已有产物会自动使用 `YYYY.MM.DD-HHMM`）。

```sh
node scripts/package-release.mjs
```

该脚本会：

1. 构建 `linux/amd64` 镜像 `surge-sync:<version>`；
2. 导出 `surge-sync-<version>-linux-amd64.tar` 到 `/Volumes/nfs/resources/Surge/`；
3. 用 `scripts/upgrade-docker.py` 生成 `surge-upgrade-<version>.py`，填入版本、镜像文件名和 SHA-256；
4. 写入 `SHA256SUMS-<version>.txt` 并校验产物。

不要覆盖已经存在的版本产物；脚本会拒绝并提示换版本。

## 5. 飞牛上线验证

已获所有者明确授权时，通过[SSH 自动更新](fnos.md)交付测试通过的 Web 和服务端文件。核对线上回执、数据挂载、备份、服务端健康及实际返回的静态资源。遇到停写阶段异常立即检查状态，遵循手册中的恢复保护。未经授权时只提供产物。禁止索取或记录密码、私钥与同步令牌。

## 6. 发布结果

完成后向所有者报告：

- GitHub Release 链接、标签、APK 文件名和 SHA-256；
- Android versionCode / versionName；
- Obsidian 三个文件是否同步及哈希；
- Docker 镜像版本、NFS 中的 tar / 升级脚本 / SHA256SUMS 路径；
- 飞牛上线状态、备份位置和验证结果。
- 若某一步失败，说明在哪一步停止、未完成什么。
