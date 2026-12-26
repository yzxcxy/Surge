# 在飞牛上更新 Surge

适用于飞牛上已有一个运行中的 Surge 同步容器，笔记保存在持久化的 `/data` 卷或目录。支持符合[容器检查条件](../scripts/nas_engine.py)的独立容器和标准单实例 Compose 项目。更新前应保留可恢复的[完整数据备份](../README.md#忘记同步口令)。本机和飞牛均使用 Python 3.11 或更高版本。

## 直接使用已有 SSH 连接

在 Mac 项目根目录运行 `npm run nas:check`。SSH 账号如果已经能直接执行 `docker ps`，无需再次授权。[项目更新命令](../package.json)按需通过 SSH 连接飞牛，不安装常驻服务。

在未纳入版本控制的项目根目录文件 `.surge-nas.json` 中填写 `{"host":"surgeadmin@nas.example.org","port":22}`，将示例账号、域名、端口替换为自己的连接信息。该文件不存放口令或密钥。系统 SSH 客户端使用本机 `~/.ssh/id_ed25519`。也可以用环境变量覆盖地址和端口，设置 `SURGE_NAS_HOST`（格式为 `user@host`）和 `SURGE_NAS_PORT`。工具严格检查已知主机，关闭 SSH 代理转发。首次连接或主机密钥变化时，由机主通过独立渠道核对飞牛主机指纹后，在本人终端完成信任设置。[OpenSSH 主机密钥检查](https://man.openbsd.org/ssh_config#StrictHostKeyChecking) · [代理转发](https://man.openbsd.org/ssh_config#ForwardAgent)

SSH 客户端在 Mac 上使用私钥完成认证。更新流程无需把私钥、密码或同步令牌交给 Codex。不要粘贴这些内容或 `docker inspect` 的完整输出。能以同一用户执行任意命令的工具仍可能读取该用户可访问的文件。若要求私钥在技术上不可读，应让持有私钥的账号与运行 Codex 的账号隔离。

## 每次迭代

| 在 Mac 项目根目录运行 | 用途 |
| --- | --- |
| `npm run nas:check` | 检查连接、权限和当前目标。 |
| `npm run nas:verify` | 只运行本机测试。检查 Node、Python、Chromium、服务健康、静态资源和接口权限。 |
| `npm run nas:deploy` | 自动重跑上述检查。全部通过后交付本次验证的 Web 和服务端文件，更新飞牛中的同一实例。 |
| `npm run nas:status` | 查询更新状态。如果连接中断，先看状态再决定是否重试。 |

应用发布包只包含 `web/` 和 `server/` 中[白名单允许的文件](../scripts/nas_prepare.py)，不包含 Android 安装包、笔记库或本机环境配置。部署授权允许更换处理数据的应用代码，请只发布可信版本。新服务端仍能使用原容器的同步令牌，网页代码可访问该站点的本机笔记。

飞牛使用已有镜像和临时数据自检。首次更新会先做一次在线备份。停写后再次备份整个 `/data`，独立核对所有普通文件的路径和 SHA-256，再切换版本。新容器需要通过健康检查、原库标识核对、网页资源比对和接口鉴权检查。不会长期运行第二套 Surge。备份和切换期间同步会中断。[升级与备份实现](../scripts/nas_engine.py)

同一版本的内容校验通过后会跳过重复切换。只有主动运行发布命令才更新飞牛，Git 提交和 GitHub 发布都不会自动连接私人服务器。

登录账号私有目录 `~/.surge-deploy/backups/` 权限为 `0700`，备份为 `0600`。恢复时优先选用 `surge-data-<发布编号>.tar.gz`。首次的 `online-<发布编号>.tar.gz` 可能包含并发写入。工具不自动清除历史备份，请定期检查空间并保留异机副本。完整恢复还需原同步口令和服务配置。请在独立空目录校验恢复结果，避免覆盖正在使用的卷。

## 更新中断时

飞牛登录账号的私有目录 `~/.surge-deploy/` 中，`target.json` 固定容器和数据挂载，`status.json` 记录最近一次部署，`backups/` 保留数据备份。最后一份停写快照用来核对库标识，正常重置同步口令的历史标识也受支持。手动更换镜像、数据卷或库会触发重新核对。[状态与目标检查](../scripts/nas_receiver.py)

**停机后升级失败，旧容器不会自动重启，后续部署会被锁定。** 先运行 `npm run nas:status`，由机主核对失败阶段、原卷和备份，再决定恢复方式。不要删除状态文件绕过锁定，也不要把旧版镜像直接挂到新数据卷。

## 可选的 Docker 组授权

**默认 Docker 环境中，加入 `docker` 组相当于取得飞牛主机的 root 权限**，范围覆盖这台机器上的其他容器和数据。请仅授权可信账号。[Docker 官方权限说明](https://docs.docker.com/engine/install/linux-postinstall/)

若机主确实要让指定账号直接管理 Docker（以下用 `surgeadmin` 举例），在本人连接飞牛的 SSH 终端执行以下命令。先确认账号和组名正确。

```sh
sudo /usr/sbin/usermod -aG docker surgeadmin
```

退出 SSH 并重新登录飞牛，运行 `id -nG` 确认组列表包含 `docker`，再运行 `docker ps` 验证无需 `sudo` 即可访问 Docker。之后可在 Mac 使用上述更新命令。

如需撤销这次加入的组权限，在飞牛终端执行以下命令。

```sh
sudo gpasswd -d surgeadmin docker
```

结束该账号的旧会话，再重新登录并用 `id -nG` 检查。移出组不会撤销其他途径授予的权限。参见 Debian 的 [usermod](https://manpages.debian.org/bookworm/passwd/usermod.8.en.html) 和 [gpasswd](https://manpages.debian.org/bookworm/passwd/gpasswd.1.en.html) 手册。
