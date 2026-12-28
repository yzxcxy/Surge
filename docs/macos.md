# Surge 笔记 · Mac 版

适用于 macOS 14 或更高版本，包含 Apple 芯片和 Intel 两种架构。桌面应用使用 AppKit 窗口和 WebKit 离线编辑器。启动时无需浏览器、Node.js 或本地服务器。[应用入口](../macos/Application.swift) · [资源加载](../macos/LocalSite.swift)

## 第一次打开

1. 从 [GitHub Releases](https://github.com/yzxcxy/Surge/releases) 下载文件名以 `universal-preview.zip` 结尾的压缩包，对照同一版本的 SHA-256 校验文件，解压后打开 `Surge Notes.app`。预览版使用临时签名，未经 Apple 公证，macOS 可能阻止打开。请参考 [Apple 的安全说明](https://support.apple.com/zh-cn/102445)，也可按下方步骤从源码构建。更换版本前先备份本地笔记。
2. Mac 应用、浏览器和手机各有独立的本地库。要使用原来的内容，先在「设置 → 同步」填入与其他设备相同的 HTTPS 地址、令牌和同步口令，等状态显示「已同步」。只在 Mac 上记事可以跳过此步。
3. 需要和 Apple 日历双向同步时，点左下角「Apple 日历」或者按 ⇧⌘,。首次使用点「授权并选择账户」，在系统提示中允许完全访问。选好账户后，点「创建日历并开启同步」。[系统权限说明](https://developer.apple.com/documentation/eventkit/accessing-the-event-store) · [同步设置](../macos/Resources/desktop.mjs)

<img src="workflows/mac-settings.png" width="720" alt="Mac 版的 Apple 日历设置，双向同步默认关闭">

只在本机使用时，可选择「我的 Mac 上」（如果该账户可用）。选择 iCloud 等云账户后，导出的标题、时间和地点会由该日历账户保存。开启 Surge 服务器同步后，导入的待办也会加密同步到同一库的其他客户端。两个开关彼此独立。

## 两边怎样编辑

系统日历中会多出一个专用的「Surge」日历。如所选账户已存在同名日历，应用会新建「Surge 2」等独立日历。应用按标识符管理自己创建的日历。新建 Apple 日程时，请在「日历」一栏选择这个专用日历。[EventKit 实现](../macos/CalendarStore.swift)

| 操作 | 结果 |
| --- | --- |
| 在 Surge 中新建有计划日的待办 | 有时间的事项默认占一小时，仅有日期的事项生成全天日程。以后改期保留日历中设置的时长。 |
| 在专用日历里新建一个普通日程 | 生成一条待办。多日活动显示在开始日。提醒、备注、联系人和附件不会作为待办内容导入。 |
| 任一边修改标题、日期、时间或地点 | 另一边跟着更新。清单步骤、重要程度、紧急程度和已有提醒保留在 Surge。导出的新日程带有打开对应待办的本机链接。 |
| 两边同时编辑 | 不同字段会合并，日期和时间视为同一组。若同一字段改成了不同值，左侧会显示待确认的条数，在「Apple 日历」中选择保留哪一版。 |
| 删除系统日程 | 待办保留，等你选择「补回日程」「取消安排」或「移至回收站」。可先检查日历账户是否在线。 |
| 删除待办或取消安排 | 可选择保留日程或者确认移除。已完成和归档的待办保留原有日程，恢复后继续同步。 |
| 暂停同步 | 保留两边的数据和本机对应关系。恢复后再核对变化。 |

<img src="workflows/mac-month.png" width="720" alt="Mac 版月历和选择日期的待办列表">

- 应用运行时会响应待办变更、系统日历变更、返回前台和定期检查。可在日历设置内点「立即同步」。关掉窗口后可从 Dock 重新打开。按 ⌘Q 退出后，下次启动再同步。
- 自动发现过去一年至未来两年的新事项。已关联的事项还会按标识符查找。暂不处理重复日程、会议邀请、未指定计划日的待办和无标题日程。[查询范围](https://developer.apple.com/documentation/eventkit/ekeventstore/predicateforevents%28withstart%3Aend%3Acalendars%3A%29) · [冲突和删除规则](../macos/Resources/calendar.mjs)
- 计划时间与通知分开。点「设置提醒」保存时可申请通知权限，或在「设置 → 待办通知」开启。应用每次向系统登记最近 60 个待触发的提醒，通知内容包含待办标题、时间和清单进度。点击通知会打开相应待办。实际送达还受系统通知和专注模式影响。[通知实现](../macos/Notifications.swift) · [Apple 本地通知](https://developer.apple.com/documentation/usernotifications/scheduling-a-notification-locally-from-your-app)
- 找不到原日历时先核对账户和权限。应用会停止写入，直到原日历可用或你明确创建新日历。新建日历会重新建立关联，旧日历中的事件不会被自动移除。
- 本机关联记录随待办写入加密的 IndexedDB，重新设置 Surge 同步口令时一起换密钥。日历索引不会上传到 Surge 服务器。建议同一套待办只在一台 Mac 上连接同一个云日历账户，以免多台 Mac 分别创建专用日历。[本地事务](../web/app.mjs) · [换密钥](../web/changes.mjs)

## 快捷键

| 快捷键 | 操作 |
| --- | --- |
| ⌘N / ⇧⌘N / ⇧⌘M | 新建笔记 / 新建待办 / 快速记录 |
| ⌘1 / ⌘2 / ⌘3 | 全部笔记 / 随笔 / 今天的待办 |
| ⌘4 / ⌘5 | 周历 / 月历，再按同一快捷键即可收起 |
| ⌘F | 搜索当前列表 |
| ⌘, / ⇧⌘, | 设置 / Apple 日历 |
| ⇧⌘R | 手动同步 |
| ⌘W / ⌘Q | 关闭窗口 / 退出应用 |

[菜单源码](../macos/Menus.swift) · [键盘操作与测试](../macos/Tests/desktop.js)

## 构建与验证

在安装了 Xcode Command Line Tools、macOS 14 或更高版本 SDK 和 Node.js 的 Mac 上，从仓库根目录运行以下命令。

```sh
npm ci
npm run mac:build
npm run test:mac
npm test
```

[构建脚本](../scripts/build-mac.sh)输出 `dist/macos/Surge Notes.app`、`Surge Notes.zip` 和 SHA-256 校验文件。默认使用临时签名。设置环境变量 `SURGE_MAC_SIGN_ID` 可以使用自己的代码签名身份。重编译后签名变化可能引起系统重新确认访问权限。正式分发前需要使用稳定的签名身份，完成公证并验证升级。

`npm run test:mac` 编译独立标识的测试包，使用真实 AppKit、WebKit、独立存储和临时 Surge 服务器。日历数据和通知权限由测试替身提供，不会操作个人日历或投递通知。图中均为示例数据。自动测试覆盖离线重开、服务器收发、清单、跨日、夏令时与冲突处理，实际账户授权和 iCloud 传输仍需在用户开启后确认。[Mac 测试](../macos/Tests/run.mjs) · [日期测试](../macos/Tests/NativeChecks.swift) · [日历合并测试](../tests/mac-calendar.test.mjs)
