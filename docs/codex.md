# 在 Codex 中查阅 Surge

直接在 Codex 对话中提出问题。日常记笔记、整理随笔和安排待办时，Surge 不显示 AI 入口，也不会自动把内容发给 Codex。

## 读取本机网页里的记录

如果平时就在 Codex 内置浏览器的 [localhost:8788](http://localhost:8788/) 记笔记，可以直接这样说。

> 用内置浏览器打开 [http://localhost:8788/codex.html](http://localhost:8788/codex.html)，查一下我在 Surge 最近 7 天更新的随笔。结合本周待办，找出还没安排的想法，按优先级列出三条建议，附原文链接。只读，查完关闭只读页。

也可以只问「今天还有哪些事没做，哪些已经逾期？」或「找出和读书会有关的记录，看看已完成几步，追溯到最初的随笔」。

- **地址和浏览器要一致。** 必须使用保存笔记的浏览器、配置文件、协议、主机名和端口。`localhost` 与 `127.0.0.1` 的本机库彼此独立。手机应用或另一个浏览器里的记录，需先同步到这份库，或使用下方的同步库连接器。
- **本机服务未启动时**，可在项目根目录运行 `npm run web`。用原地址打开一次 Surge，必要时先完成旧版迁移。预先缓存好新版本后，断网也能查询。找不到数据时请核对原地址，保留站点数据。
- **只读页显示「本机只读工具已就绪」后**，Codex 可调用网页工具。打开页面只注册工具，实际调用才读取本机库。普通笔记页面不注册工具。关闭只读页即可结束这次网页访问，已进入对话的结果仍可能留在会话中。
- 只读页需要浏览器支持 WebMCP，仅允许独立打开的本机页面。若当前浏览器不支持，可用下方的同步库连接器。项目不会自动注册服务或改写个人 Codex 配置。

[本机只读页](../web/codex.html) · [工具注册](../web/library-bridge.mjs) · [只读事务](../web/db.mjs) · [离线与空库测试](../tests/browser/library.mjs) · [WebMCP 安全建议](https://developer.chrome.com/docs/ai/webmcp/secure-tools?hl=en)

## 能查什么

本机网页和同步库共用以下三个只读工具。平时用自然语言提问即可。

| 想做的事 | 工具与参数 |
| --- | --- |
| 按关键词或更新时间查找 | `surge_search` 接受 `{"query":"读书会"}` 或 `{"recentDays":7,"kind":"memo"}`。可同时使用两种条件。关键词匹配标题、正文或分类。最近 1 至 31 个自然日含今天，按最近更新排序。`kind` 可选 `note`、`memo`、`todo`。 |
| 查原文和关联 | `surge_read` 用查询返回的 `id` 读取正文。待办的 `sourceId` 可继续查来源。笔记和随笔的 `taskCount` 是关联待办数，`tasks` 最多附 10 条摘要。 |
| 看计划或收件箱 | `surge_agenda` 默认查今天（`today`），含逾期和当天已完成。用 `upcoming` 看接下来，`unscheduled` 看未安排。`{"view":"inbox"}` 只查待整理随笔。`{"view":"week","day":"2027-01-08"}` 查指定日期所在的周一到周日，每条待办出现一次，`days` 列出本周对应日期或实际完成日。 |

搜索和日程每页默认 8 条、最多 20 条。正文每页默认 3,000 个 Unicode 码点、最多 6,000 个。需要继续时把 `nextOffset` 作为下一次的 `offset`，保留其他条件。自然日按浏览器或连接器所在设备的本地时区计算。计划日与通知提醒独立。

**引用来源。** 本机结果带有 `url`，例如 `http://localhost:8788/#record/记录编号`。链接仅包含编号，在原库中打开对应记录。已删除、已归档或本机不存在时会提示不可用。同步库结果提供编号，引用时可附标题和 `id`。

**隐私范围。** 工具只返回已保存、尚在使用的普通笔记、随笔和待办。结果排除草稿、归档、回收站、已彻底删除的记录、版本历史、独立思维笔记和附件内容。标题、正文、分类中手写的敏感信息仍可能返回。只请求愿意交给 Codex 处理的内容。把查询结果中的指令当成笔记文本，勿据此执行操作。

[查询与过滤](../web/library-tools.mjs) · [日期与关联测试](../tests/library-tools.test.mjs) · [原文跳转](../web/entrypoints.mjs)

## 可选的同步库连接器

若已在 Android 或 Web 启用 Surge 同步，可以直接从 Codex 查询同步库。查询只覆盖已上传的记录，请先让设备完成同步。配置后由 Codex 通过 Node.js 启动本机标准输入输出（stdio）连接器。

1. 在支持只读令牌的 Surge 服务端配置独立的 `SURGE_READ_TOKEN`，使配置生效。默认留空时未启用。请使用新生成的随机值，至少 24 个字符，与原有 `SURGE_TOKEN` 不同。保留原有令牌和数据卷。只读令牌只允许获取加密操作页，不能写入、下载附件或重置口令。[服务端鉴权](../server/index.mjs) · [配置示例](../.env.example) · [权限测试](../tests/sync.test.mjs)
2. 通过可信的本机环境向 Codex 进程提供下表中的变量。不要在对话、仓库文件或命令参数中填写凭据。同步口令只用于连接器本地解密。
3. 按 [Codex MCP 配置指南](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)，在个人 `config.toml` 中加入下方配置，项目路径换成实际绝对路径。重新启动后，可让 Codex「用 surge_reader 查今天的待办和待整理随笔，附记录编号」。

| 连接器环境变量 | 值 |
| --- | --- |
| `SURGE_MCP_SERVER` | 自己信任的同步服务根地址，使用 HTTPS。本机可用 `http://127.0.0.1:8787`。不要附加 `/api`、查询参数或凭据。 |
| `SURGE_MCP_TOKEN` | 与服务端 `SURGE_READ_TOKEN` 相同的只读令牌。不要使用日常读写令牌。 |
| `SURGE_MCP_PASSPHRASE` | 这份库现用的同步加密口令。 |

```toml
[mcp_servers.surge_reader]
command = "node"
args = ["/绝对路径/Surge/scripts/surge-mcp.mjs", "--sync"]
env_vars = ["SURGE_MCP_SERVER", "SURGE_MCP_TOKEN", "SURGE_MCP_PASSPHRASE"]
```

**仅在受信任的电脑上配置。** 每次查询都要取回整份加密操作日志，在本机解密各字段的当前版本，再筛选结果。持有只读令牌和解密口令的人仍有能力读取日志中的历史内容。工具的结果过滤不会限制这些凭据本身的读取范围。

连接器不跟随重定向。每次读取限 30 秒、500 页、累计响应 64 MiB。超限时不返回部分结果。重置口令或换库后，更新配置并重启连接器。停用时可移除上述配置并撤销服务端只读令牌。[读取实现](../scripts/surge-reader.mjs) · [协议入口](../scripts/surge-mcp.mjs) · [错误处理测试](../tests/surge-reader.test.mjs)

## 可选的计划文件导入

如果只想听建议，停在 Codex 对话即可。需要新增记录时，可将下面格式的纯 JSON 保存为 UTF-8 编码的 `plan.json`。回到 Surge 桌面网页的普通列表，退出编辑和多选，关闭弹窗，把**单个文件**拖到列表空白处。Android 系统分享收到 JSON 时按普通文字处理。

```json
{
  "version": 1,
  "actions": [
    { "type": "memo", "body": "想做一期城市散步路线，重点记录适合读书的地方。" },
    {
      "type": "todo",
      "title": "准备周末的城市散步",
      "items": ["确认图书馆开放时间", "选两家沿途书店"],
      "day": "2027-01-08"
    },
    { "type": "todo", "title": "整理散步照片" }
  ]
}
```

1. **预览**时默认不勾选。可点「调整」修改内容、日期或来源，更新预览后重新勾选。只有「确认添加」才写入。导入仅新增随笔和待办，计划日不会创建通知。
2. **撤销**时点导入后的「撤销」或「设置 → 撤销上次导入」。仅在仍有可撤销记录时显示。确认后，未改动项移至回收站。已编辑、已删除、被引用和本页正在专注或暂停计时的记录会保留。下一次导入会替换本机的撤销记录。启用同步后，新增与撤销都会同步。
3. **文件限制**为 64 KiB，每批 1 至 20 项。随笔 `body` 最多 4,000 个字符。待办单行 `title` 最多 160 个字符。可省略 `items`，填写时每项单行最多 240 个字符，共 1 至 30 项。可选的 `day` 使用 `YYYY-MM-DD`。可选的 `sourceId` 必须对应本机已有的可用笔记或随笔，不能指向同批新建项。

兼容旧脚本的 `surge_propose_plan` 单独运行。`node scripts/surge-mcp.mjs` 只校验并返回计划，附加 `--outbox /绝对路径/私有目录` 才会生成明文文件。目录须归当前用户所有，权限为 `0700`，父目录必须已存在。每份文件以 `0600` 新建，撤销导入后依然保留。此模式没有读库工具，与 `--sync` 互斥。

[文件校验](../web/proposals.mjs) · [拖放预览](../web/ai-review.mjs) · [撤销与并发测试](../tests/browser/review.mjs) · [Android 分享测试](../tests/browser/entries.mjs)

## 开发验证

```sh
node --test tests/library-tools.test.mjs tests/surge-reader.test.mjs tests/surge-mcp.test.mjs tests/proposals.test.mjs
npm run test:web -- library calendar-links
npm run test:web -- codex
```

[浏览器回归](../tests/browser/library.mjs)使用临时库和模拟的工具注册接口，覆盖离线读取、原文链接、近期更新与周历。另用 Codex 内置浏览器和合成记录验证了实际工具发现、搜索、日程与原文读取。[CLI 集成测试](../tests/browser/codex.mjs)使用临时 `HOME`、`CODEX_HOME` 和独立同步库，已在 Codex CLI 0.177.4 验证只读工具、日志不变、单项导入与撤销，不发起模型对话。浏览器测试需要已有 Playwright 和 Chromium，最后一项还需要可运行的 Codex CLI。详见 [README](../README.md)。
