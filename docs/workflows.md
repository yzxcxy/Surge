# Surge 的记录和计划

下方截图来自独立测试库，示例数据不会在首次启动时写入。日常使用可以选择 Web、Android 或 [Mac 客户端](macos.md)。待办操作和日历截图更新于 2026-12-28，文末保留历史版本的验证记录。

## 界面与阅读

首页以浅蓝到浅杏的渐变衬托白色卡片，深色模式用深蓝与暖灰。黄色标记新建操作、选择的日期和已完成的勾选。列表适合连续浏览，宫格方便对照。点搜索右侧的图标切换布局。没有分类时，首页省去重复的筛选栏，仍可从文件夹图标进入分类管理。

<img src="workflows/mobile.png" width="30%" alt="浅色列表"> <img src="workflows/grid.png" width="30%" alt="手机双列宫格"> <img src="workflows/settings.png" width="30%" alt="主题和毛玻璃设置">

编辑器留出大块浅色书写区域。桌面下方的工具栏提供图片、录音、绘图、思维导图、附件、清单和文字格式。点右上角的叠纸图标切换白纸、米色、浅粉、浅绿、浅蓝、浅紫。重复选中当前纸张不会更新修改时间。换色会保留原字段中其他信息。设置里的主题、语言和毛玻璃仅对本机生效。

![编辑器示例](workflows/editor.png)

独立思维笔记和正文中的导图用同一套布局。两侧分支按子树大小留出空间，切换大纲和导图时沿用原文。选中节点后可以从底栏居中、编辑、增补同级或子级。节点只预览前三行，编辑时可读完整内容。[导图示例](workflows/mindmap.png) · [布局实现](../web/mindmap-layout.mjs) · [六种宽度和 109 个节点的布局测试](../tests/mindmap-layout.test.mjs)

[页面结构](../web/index.html) · [主题和卡片](../web/workspace.css) · [纸张和设置](../web/style.css) · [线性图标](../web/ui.mjs) · [应用图标源图](../scripts/generate-icons.mjs) · [外观与键盘回归](../tests/browser/appearance.mjs)

## 先记，再安排

拿筹备读书会为例。在首页输入「下一次读书会，从一张照片聊起」，按 **存为随笔**。回家后再打开「随笔 → 待整理」，点 **转为待办**，补上「选照片」「写提纲」，选周末并保存。阅读原文时可以打开关联清单，执行时也能点待办下方的来源回看原文。

打开「待办」默认看今天。新建或从笔记、随笔转为待办时默认选今天。在日历里新建会选中正在查看的日期，在「未安排」里新建则留空。已有待办保留原来的日期设置。

<img src="workflows/week.png" width="30%" alt="跨月周历及未安排入口"> <img src="workflows/month.png" width="30%" alt="月历中选中 12 月 28 日，下方按计划时间显示两项待办"> <img src="workflows/task-details.png" width="30%" alt="分别设置计划时间、地点、重要程度和紧急程度">

| 场景 | 操作 | 结果 |
| --- | --- | --- |
| 赶时间，先存一条 | 在笔记或随笔页直接写。桌面按 Q 进入快速输入，Ctrl 或 ⌘ 加回车保存 | 输入中的草稿留在本机。随笔写入成功后才清空输入。直接点「存下并安排」也会先保留原文，取消待办仍能找回随笔。 |
| 清理收件箱 | 选择「待整理」。仅供参考的内容点「标为已整理」，想行动时再转为待办 | 标记可以撤销或放回。[有关联待办的随笔](workflows/inbox.png)自动算作已整理。归档的待办仍保留关联，解除或删除最后一个关联后按手动标记重新归类。 |
| 把讨论变成下一步 | 在笔记中选中文字后点顶部勾选图标，或直接从随笔转为待办 | 识别未完成的清单、项目符号和编号，普通多行随笔默认每行一项，可点「首行改作标题」。网页标题后的独立链接留在原文。再次从同一随笔添加时保留来源、留空新任务。 |
| 已有待办需要补背景 | 打开待办，选择「关联笔记或随笔」，按正文或标题查找。已有来源时点「更换来源」 | 保存后更新双向入口。每个待办可以有一个来源，同一原文可对应多个待办。解除关联会保留双方内容。 |
| 选日与收起日历 | 点「周历」或「月历」，点日期查看当天事项。用左右按钮翻页，点「回到今天」返回当日 | 两种日历共用选中日期。再点当前日历、点右上角的 ×、按 Esc 或 Android 返回键，可以收起日历并回到之前的列表。 |
| 排下周计划 | 在周历或月历选一天，点「从未安排选入」，按内容或地点查找并勾选多项 | 一次改期并可整批撤销。圆点表示当天仍有未完成的事项。点卡片上的日期可单独更改日期或时间。 |
| 安排时间和地点 | 选计划日后可填写时分。地点可写地址、会议室或线上会场名称 | 日期和时间使用本地日历与钟表。清除时间会保留日期，选「不指定」会一并清除计划时间。地点可搜索，无需定位权限。 |
| 区分轻重缓急 | 重要程度和紧急程度分别选低、中、高，点「未设」可移除对应标记 | 同一天先按计划时间排列。没有计划时间时参考当天提醒，其余排在后面。同一时间优先置顶项，再依次比较紧急程度和重要程度。 |
| 执行与回顾 | 「今天」集中显示逾期、今天和今天已完成。展开清单逐项勾选，或打开待办开始 [25 分钟专注](workflows/focus.png) | 日历按实际完成日显示已完成项。旧版未记录完成时间的事项可在「已完成」查看。计时可暂停，点笔记顶部倒计时也能控制，计时结束不会自动打勾。 |
| 找回内容 | 按 / 搜索，点其他类型的命中数跨页查找。桌面侧栏或移动端设置进入归档和回收站 | 搜索涵盖尚未滚动加载的条目。笔记菜单里可查看标题和正文历史，恢复会生成新版本。 |

清单里回车增加下一项，Alt 加上下方向键可以调整顺序。粘贴多行文本会拆分为步骤并保留勾选状态，一次最多 150 项。普通笔记里的清单独立保留，关联待办不会随原文勾选自动变化。[提取与分组](../web/planner.mjs) · [卡片与日历](../web/workspace.mjs) · [日历、改期和事项详情回归](../tests/browser/planning.mjs) · [专注](../web/focus.mjs)

## 本地预览与旧笔记

本地运行 `npm run web`，打开 [localhost:8788](http://localhost:8788/)。首次加载并完成缓存后，即使本机服务关闭，页面也能从旧的离线副本启动。电脑仍能上网时也可能遇到这种情况。

- 看到旧布局时，先保留正在编辑的内容，运行本机服务并在同一个地址刷新。不需要删除缓存或清空站点。新版首页上方可直接搜索，标题下方显示「记下一个想法…」。
- 新版从本机离线副本启动时显示「当前使用离线预览」。展开可查看恢复方法。只有点「检查连接」才向同源静态样式地址发送一次 HEAD 请求。恢复后等待手动刷新，避免打断未保存的输入和专注计时。此提示独立于笔记同步状态。[离线显示逻辑](../web/sw.js) · [连接检查](../web/ui.mjs) · [离线截图](workflows/offline-preview.png)
- 无标题的普通笔记用首行文字展示卡片标题。表格行在预览里显示单元格内容，编辑器仍可打开原表格。这些显示调整不写入标题、正文、版本历史或同步操作。[卡片回归](../tests/browser/workflows.mjs) · [表格预览](../web/rich-editor.mjs)

## 快捷入口和提醒

- Android 支持系统分享纯文本。在预览页可以修改、取消、存为随笔或存下并安排。无需清空首页已有草稿。长按应用图标可找「快速记录」和「今天的待办」，实际显示取决于桌面启动器。
- PWA 提供 [快速记录](../web/manifest.webmanifest)、今天的待办、待整理随笔三个快捷入口。支持快捷方式的浏览器可在安装后显示。首次加载并完成离线缓存后，断网也能打开。
- 计划日期和时间用于排程。点「设置提醒」时，尚未过去的计划时间会作为初始选项，确认后才会设置提醒。改期不会移动已有提醒。没有计划日但有提醒时，按提醒日期展示。重复提醒只对仍未完成的任务生效。
- Web 保存提醒时间。Android 允许通知后可以收到系统提醒，点通知进入对应待办。精确闹钟授权和系统省电策略会影响到达时间。专注计时只随本页会话保留，没有另加后台通知或声音。

[Android 接收与排队](../web/entrypoints.mjs) · [快捷方式注册](../android/app/src/main/java/org/surge/notes/MainActivity.java) · [提醒日期测试](../tests/todo-reminders.test.mjs) · [离线快捷入口测试](../tests/browser/entries.mjs)

## 从 Codex 查笔记和计划

日常笔记界面不提供 AI 入口。若数据保存在 Codex 内置浏览器的本机网页，可以直接使用下面这段请求。

> 打开 http://localhost:8788/codex.html，结合最近七天的随笔和本周待办，列出尚未安排的想法，附原文链接。只读，查完关闭此页。

只读页要求同一浏览器配置、同源地址和 WebMCP 支持。查询在工具被调用后发生。手机数据保存在独立的库里，跨设备可选用已同步的数据和 `--sync` 连接器。工具不会在普通网页或 Android 应用中开启。查询会把实际返回的内容交给调用方。[使用和隐私范围](codex.md) · [本机接口](../web/library-bridge.mjs) · [同步库读取](../scripts/surge-reader.mjs)

如果希望新增随笔或待办，可将单个 [JSON 计划文件](codex.md#可选的计划文件导入) 拖到桌面网页的空闲列表。逐项预览、调整和勾选后确认，设置中可以撤销最近一批。撤销会保留后来改动、被引用或正在专注的记录。Android 系统分享收到 JSON 时按普通文字处理。[桌面导入预览](workflows/review.png) · [导入测试](../tests/browser/review.mjs) · [系统分享测试](../tests/browser/entries.mjs)

## 改进顺序与依据

| 优先级 | 原先的阻碍 | 当前处理与验证依据 |
| --- | --- | --- |
| P0 保住已有内容 | 旧记录与新状态要兼容。存储不足、并发标签页、口令切换和中断写入可能造成状态不一致 | 保持原库结构及同步协议。先准备加密操作，在同一事务核对版本并提交。失败后可以重试，冲突的在编正文可另存副本。见[存储](../web/db.mjs)、[故障复现](../tests/browser/integrity.mjs)、[服务端日志测试](../tests/server-log.test.mjs)。 |
| P1 缩短记录到执行的路径 | 想法、笔记和独立待办之间需要重复输入，很难回溯。需要安排日期时还要考虑提醒 | 共享快速输入、待整理和双向关联，计划日与提醒分开，周历直接选入已有任务，今天集中执行。见[日常流程](../tests/browser/workflows.mjs)、[编辑器回归](../tests/browser/editor.mjs)。 |
| P1 适应移动与长时间使用 | 小屏输入、返回键、跨页查找和长列表影响记录速度 | 软键盘弹出时保留保存按钮，退出前检查未保存修改。列表按需加载，搜索和计数用完整数据。见[界面](../web/workspace.css)、[分段加载](../web/ui.mjs)、[快捷入口与大列表测试](../tests/browser/entries.mjs)。 |
| P1 阅读和操作 | 绿色主题偏离原来的卡片风格，小屏按钮、纸张菜单和编辑器工具栏分散 | 浅蓝与暖桃底色、白色纸张、琥珀色操作，统一图标和触控布局。见[外观测试](../tests/browser/appearance.mjs)。 |
| P2 辅助整理与执行 | 希望直接在 Codex 查阅内容，自主决定哪些计划进入笔记库 | 独立只读查询，保留可选文件导入和本机计时。见[只读测试](../tests/browser/library.mjs)、[专注面板回归](../tests/browser/focus-panel.mjs)、[导入与撤销](../tests/browser/review.mjs)。 |

## 数据保存与兼容范围

- Web 和 Android WebView 都继续使用 IndexedDB 的 `surge-v1` 数据库，结构版本为 2。操作、附件、元数据分别在 `ops`、`blobs`、`meta`。首次切换到新版不需要清库。旧口令库仍走原来的迁移入口。浏览器不同来源、不同配置文件和 Android 应用有各自的本机库。请勿通过清除站点或卸载解决读取问题。[数据库](../web/db.mjs) · [旧版迁移回归](../tests/browser/workflows.mjs)
- 原本的颜色字符串仍可用。带计划信息或整理标记的记录复用已加密的 `background` 字段，保存颜色、版本、计划日期和时间、地点、重要程度、紧急程度、完成时间和来源编号。来源链接从待办反查，转为待办时不改原文。现有服务端协议仍为 v1。旧客户端不能展示新信息，改写这个字段会覆盖同字段的其他信息，建议各设备一并更新。[元数据读写](../web/planner.mjs) · [加密写入](../web/changes.mjs)
- 同一字段离线修改后仍按逻辑时钟和设备编号确定最终版本，不会逐字合并。标题与正文可从笔记历史恢复。同一浏览器多个窗口操作时，会检查写入版本。若正在编辑的字段冲突，可选择「另存副本」。设备草稿和最近一批导入的撤销信息加密存放在本机，切换同步密钥时一起重新加密。[并发测试](../tests/browser/integrity.mjs) · [同步测试](../tests/browser/sync.mjs)
- v1 服务端每个加密字段最多 200,000 个字符。超过时本机保留完整内容，并在启用同步后提示拆分，其他记录可以照常上传。缩短后同步正常版本，超过上限的旧版本仍只在本机。超长内容未解决前无法完成同步口令重置。[服务端校验](../server/index.mjs) · [批量上传](../web/core.mjs) · [口令重置测试](../tests/rekey.test.mjs)
- 彻底删除会清理本机旧操作和当前正文独占的附件，保留删除标记，与其他记录共用的附件仍保留。在服务端已上传的历史密文仍留在追加日志和附件目录中。同步不是独立备份，请另行留存重要内容并按 [README](../README.md) 备份完整数据卷。服务端遇到日志中间损坏会停止加载，末尾写入被打断时先保留原文件再恢复完整前缀。[清理测试](../tests/browser/integrity.mjs) · [日志恢复](../tests/server-log.test.mjs)

## 设计参考

- 阅读了 [Frontend Design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)、[UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/main/.claude/skills/ui-ux-pro-max/SKILL.md) 和 [Impeccable](https://impeccable.style/) 的公开设计指南。本次取用统一的字体与色彩层级、可辨认的图标、响应式检查和减弱动态效果，保留早期 Surge 浅蓝与暖桃的基调。项目无需安装这些工具。
- 主操作按钮按 [WCAG 文字对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) 的普通文字阈值 4.5∶1 检查。主要操作区用 [WCAG 最小目标尺寸](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) 的 24 像素作为下限。[实际覆盖范围](../tests/browser/appearance.mjs) 仅代表已检查的控件。
- Android 使用已有的 [启动画面库](https://developer.android.com/develop/ui/views/launch/splash-screen)，并参照[系统栏布局](https://developer.android.com/develop/ui/views/layout/edge-to-edge)处理键盘、状态栏和导航栏实际占用的区域。[Android 外观桥接](../android/app/src/main/java/org/surge/notes/SurgeAppearancePlugin.java)
- [Joplin 的笔记与待办](https://joplinapp.org/help/apps/to-dos/)把待办作为独立内容类型。Surge 从原文提取后保留双方，适合一份资料引出多件事。
- [Todoist 的近期计划](https://www.todoist.com/help/todoist/get-started/plan-your-week-with-the-upcoming-view-OKOg1mR8)提供按天选择和安排事项的参考。Surge 在同一周历中补上了从未安排列表多选的操作。
- [番茄 ToDo](https://apps.apple.com/cn/app/id1242689729)启发了从待办启动专注的入口。计时保持可选，没有引入打卡、排行或强制锁定。
- 分享、快捷方式与连接器分别参照 [Android 文本接收](https://developer.android.com/training/sharing/receive)、[Android 快捷方式](https://developer.android.com/develop/ui/views/launch/shortcuts/creating-shortcuts)、[PWA 清单快捷入口](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/shortcuts) 和 [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)。

## 本轮验证

使用本机已有工具、合成内容、临时同步目录和空白 Android 15 模拟器。没有连接生产同步服务，没有在原有模拟器或实体设备安装。

| 环境 | 结果与复测方法 |
| --- | --- |
| Node.js 26 | `npm test` 通过 86 项，覆盖离线合并、加密附件、长文与口令迁移、日历、提案校验、MCP 消息和 PWA 缓存等。[测试文件](../tests) |
| Chromium | `npm run test:web` 通过 31 组。包括 320 像素窄屏、深浅主题、中英文、横屏软键盘、两设备同步、两个窗口并发、额度不足、离线快捷入口、历史、图片注释、导图、只读查询、导入调整、部分应用和撤销。[测试入口](../tests/browser/run.mjs) |
| 周历与手机专项 | 周历勾选后，任务会移到实际完成日。先前测试偶尔因等待已移除的复选框超时。改成核对持久化的完成时间，连跑五次 `npm run test:web -- week mobile` 通过。手机用例还检查 52 次每周提醒、调整进度后更新通知和完成后的取消。[周历](../tests/browser/planning.mjs) · [移动端](../tests/browser/workflows.mjs) |
| 界面图标 | [57 个 SVG 图标](../web/ui.mjs)覆盖 113 处静态 `data-icon` 绑定。使用现有 Resvg 在 12、14、16、18、20、22、24 和 32 像素分别渲染，456 个结果均存在可见笔画。动态控件还通过[浏览器检查](../tests/browser/appearance.mjs)。 |
| 本地预览升级 | `npm run test:web -- preview-upgrade` 单独通过。需要本机已有 3d78c3a 的 Git 历史。使用旧界面创建 4 条无标题笔记，关闭服务后重开，在同一端口换用新版，等新缓存接管，再次离线并保留草稿重连。[实测用例](../tests/browser/preview.mjs) |
| 本机 Codex CLI 0.177.4 | 单独运行 `npm run test:web -- codex` 通过。用独立的临时配置发现并调用三个只读工具，查询测试同步库、读取原文、核对近期随笔与待整理列表。另测生成文件、选择一项、确认来源和撤销。没有发起模型请求。[测试](../tests/browser/codex.mjs) |
| Android | 离线构建调试包并通过应用模块的 4 项单测，其中 3 项覆盖分享文本，另 1 项为原有示例。APK 的 30 个 Web 资源逐个比对一致。`apksigner verify --verbose` 验证 v1、v2 签名通过，同时提示 38 个 `META-INF` 条目没有 JAR 签名保护。[分享单测](../android/app/src/test/java/org/surge/notes/ShareTextTest.java) |
| Obsidian 与升级工具 | 在插件目录使用已有 TypeScript 编译器检查类型，插件 12 项测试与构建通过。Python 41 项升级和发布测试通过。[插件用例](../obsidian/plugin.test.mjs) · [升级用例](../tests/test_upgrade_docker.py) |

浏览器回归依赖现有的 Playwright 和 Chromium。模块在其他目录时可以用 `SURGE_PLAYWRIGHT=/绝对路径/playwright npm run test:web`。连接器回归还需要本机能运行 `codex`。在 `obsidian` 目录使用 `./node_modules/.bin/tsc --noEmit && npm test && npm run build` 验证插件。在项目根目录使用 `python3 -B -m unittest discover -s tests -p 'test_*.py'` 验证升级工具。

已有依赖时，Android 的本机构建检查可以从仓库根目录执行。

```sh
node_modules/.bin/cap copy android
cd android
./gradlew --offline --no-daemon :app:assembleDebug :app:testDebugUnitTest
```

### Android 15 实测

在本轮创建的临时 Android 15 实例中，以系统启动器、系统分享和 Surge 本地调试 WebView 操作合成记录。沿用包名和调试签名覆盖安装，原有测试笔记、关联进度和待整理随笔原样保留。[本地分享处理](../android/app/src/main/java/org/surge/notes/SurgeCapturePlugin.java) · [启动器注册](../android/app/src/main/java/org/surge/notes/MainActivity.java)

- [长按新版应用图标](workflows/android-shortcuts.png)可见「快速记录」和「今天的待办」。系统为英文时显示 Capture、Today。[快速记录](workflows/android-capture.png)自动聚焦随笔输入框，点 Today 打开[今日待办](workflows/android-today.png)。当天事项也可在[周历](workflows/android-week.png)查看。
- 分享关于读书会的文字，选择「存下并安排」，将短标题改成「问大家读书会想带哪一本书」并选明天。周历显示这条任务，点击来源可[读到原文](workflows/android-source.png)。[随笔卡片](workflows/android-linked.png)也保留返回任务的链接。系统分享的 [JSON 示例](workflows/android-json.png)只作为普通文本预览。
- [浅色](workflows/android-settings.png)和[深色](workflows/android-dark.png)设置切换后界面正常。软键盘出现时，[口令框和同步按钮](workflows/android-settings-ime.png)都在可见区域。测试没有提交同步口令。

<img src="workflows/android-share.png" width="30%" alt="收到系统分享"> <img src="workflows/android-arrange.png" width="30%" alt="调整标题并安排在明天"> <img src="workflows/android-tomorrow.png" width="30%" alt="次日周历和来源">

<img src="workflows/android-home.png" width="30%" alt="覆盖安装后的笔记和关联数"> <img src="workflows/android-editor.png" width="30%" alt="编辑页回看关联计划"> <img src="workflows/android-keyboard.png" width="30%" alt="竖屏软键盘与待办编辑区">

横屏打开软键盘后，该实例留给网页约 150 个 CSS 像素的高度。其中状态栏占 24，工具栏占 44，正文仍有约 82。转待办后，来源、首个输入框和保存按钮同时可见。此结果只代表本次模拟器的屏幕和键盘设置。[横屏样式](../web/workspace.css) · [自动回归](../tests/browser/appearance.mjs)

<img src="workflows/android-landscape.png" width="49%" alt="横屏输入时的笔记工具栏和正文"> <img src="workflows/android-landscape-task.png" width="49%" alt="横屏转待办时的来源和保存按钮">

#### 系统提醒

在临时模拟器内允许通知和精确闹钟，将「确认周末读书会的集合地点」设为 15:41 提醒。返回笔记页后把应用切至后台。系统通知出现在 15:41，点开后显示相同的标题、时间和来源「读书会｜从照片开始」。提醒第二行只显示提醒类型、时间和适用的清单进度。测试时设备使用 12 小时制，Android 时间选择器由系统决定显示格式。[设置时间](workflows/android-time.png) · [通知内容与跳转](../web/app.mjs) · [状态栏图标](../android/app/src/main/res/drawable/ic_surge_task.xml)

<img src="workflows/android-reminder-task.png" width="30%" alt="待办设置 15:41 提醒"> <img src="workflows/android-alarm.png" width="30%" alt="应用在后台时出现系统通知"> <img src="workflows/android-alarm-open.png" width="30%" alt="从通知回到带有来源的待办">

### 仍需验证

AndroidX 仪器测试及部分第三方模块测试所需依赖在本机离线缓存中不全。没有为此下载依赖。下一轮适合在实体设备复查厂商省电策略、拍照和录音权限、实际日常数据量下的耗电与定时提醒。构建日志还包含 flatDir、SDK XML 版本和旧版返回键 API 的警告。上面的模拟器实测使用预发布调试包，部分设置截图显示旧版本号。1.9.0 正式包沿用原发布证书，Android versionCode 为 23。请保留已有安装的数据，尤其不要为切换签名卸载唯一存有笔记的应用。
