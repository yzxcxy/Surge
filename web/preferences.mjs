const translations = {
  '当前使用离线预览': 'Offline preview',
  '仍可在本机记录。要查看最新界面，请在项目目录运行 npm run web，保存输入后刷新此页。请勿清除站点数据。': 'You can still write locally. To see the latest interface, run npm run web in the project folder, save your changes and refresh. Keep your site data.',
  '检查连接': 'Check connection',
  '本地预览服务仍未连接。': 'Local preview is still unavailable.',
  '本地预览已连接，请保存输入后刷新此页。': 'Preview is available. Save your changes and refresh this page.',
  '等待同步': 'Pending sync', '部分仅在本机': 'Partially synced',
  '有记录过长，请拆分后重新同步': 'Split oversized records and sync again.',
  '已同步，过长的旧版本仅保存在本机。': 'Synced. Oversized older revisions are kept on this device.',
  '暂时无法打开笔记': 'Unable to open notes', '重新打开': 'Try again',
  '请保留本机数据，不要卸载应用或清除站点数据。检查可用空间、存储权限和备份后再试。': 'Keep your local data. Do not uninstall the app or clear site data. Check storage space, permissions and backups before trying again.',
  '专注 25 分钟': 'Focus 25 min', '查看计时': 'View timer', '关闭计时': 'Stop timer', '请先保存修改，再开始计时。': 'Save changes before starting the timer.',
  '导入计划': 'Import plan', '撤销上次导入': 'Undo last import',
  '快速记录': 'Quick capture', '存下并安排': 'Save & plan',
  '分享内容过长，请分段分享': 'This text is too long. Share it in shorter sections.',
  '本机没有这条记录，或已移除、归档': 'Record unavailable on this device, removed or archived.',
  '这条待办已移除或已归档': 'This task was removed or archived.',
  '记录随笔': 'New memo', '保存失败，点击重试': 'Save failed. Retry',
  '加载更多': 'Load more',
  // Capture, triage and search
  '整理': 'Organize', '筛选': 'Filters', '查看': 'View',
  '记下一个想法…': 'Capture a thought…', '随笔内容': 'Memo text', '存为随笔': 'Save memo',
  'Ctrl / ⌘ + Enter 保存': 'Ctrl / ⌘ + Enter to save',
  '草稿已保存在本机': 'Draft saved locally', '草稿未保存，请重试': 'Draft not saved. Try again.',
  '其他窗口已有草稿，本次输入请及时保存': 'A draft changed in another window. Save this memo before leaving.',
  '内容已变化，请刷新后重试': 'The content changed. Refresh and try again.',
  '保存失败，请检查本机空间后重试': 'Could not save. Check your device storage and try again.',
  '已置顶': 'Pinned', '已取消置顶': 'Unpinned',
  '已存为随笔': 'Memo saved', '已移至回收站': 'Moved to trash', '已放回收件箱': 'Moved to inbox',
  '全部随笔': 'All memos', '待整理': 'Inbox', '已整理': 'Filed',
  '转为待办': 'Create task', '再加待办': 'Add task', '放回收件箱': 'Move to inbox', '标为已整理': 'File',
  '没有匹配的结果': 'No results', '换一个关键词，或清除搜索。': 'Try a different keyword or clear the search.',
  '清除搜索': 'Clear search', '收件箱已清空': 'Inbox empty', '新随笔会出现在这里。': 'New memos will appear here.',
  '还没有已整理的随笔': 'No filed memos yet',
  '关联待办或标为已整理后，可以在这里回看。': 'Link a memo to a task or file it to see it here.',
  '先记下想法，之后再决定是否安排成待办。': 'Capture an idea now and decide later whether to make it a task.',
  '新建一篇笔记，或在上方随手记下想法。': 'Create a note or jot down an idea above.',
  '回收站是空的': 'Trash is empty', '还没有归档记录': 'No archived items yet',
  '已归档': 'Archived', '彻底移除': 'Delete permanently', '来源已移除': 'Source removed',

  '网页只保存提醒时间。同步到 Android 并允许通知后，可在手机上收到提醒。': 'The web app saves reminder times. To receive alerts, sync to Android and allow notifications.',
  '这会覆盖导图中尚未保存的修改，继续恢复吗？': 'Restore this version and discard unsaved mind map changes?',
  '关联笔记或随笔': 'Link a memo or note', '更换来源': 'Change source',
  '首行改作标题': 'Use first line as title', '首行也算待办': 'Include first line as a step',
  // Tasks and calendar
  '待办计划': 'Tasks', '今天': 'Today', '明天': 'Tomorrow', '后天': 'In two days', '未安排': 'Unscheduled',
  '周计划': 'Weekly plan', '周历': 'Week', '上一周': 'Previous week', '下一周': 'Next week',
  '月历': 'Month', '收起日历': 'Close calendar',
  '回到今天': 'Today', '已逾期': 'Overdue', '已过期': 'Overdue', '接下来': 'Upcoming',
  '计划日': 'Plan date', '计划时间': 'Plan time', '清除计划时间': 'Clear plan time',
  '安排': 'Schedule', '安排日期和时间': 'Schedule date and time', '安排今天': 'Add for today',
  '重要程度': 'Importance', '紧急程度': 'Urgency', '重要性': 'importance', '紧急度': 'urgency', '原计划': 'Planned',
  '未设': 'None', '低': 'Low', '中': 'Med', '高': 'High',
  '地点': 'Location', '添加地点（可选）': 'Add a location (optional)',
  '不指定': 'No date', '来自随笔': 'From memo', '来自笔记': 'From note',
  '不指定计划日时，按提醒日期显示。改期不会更改提醒。': 'Without a plan date, the task appears on its reminder date. Rescheduling keeps the reminder unchanged.',
  '计划时间不会发送通知，需要时可单独设置提醒。': 'Set a separate reminder if you want a notification.',
  '安排已更新': 'Schedule updated', '待办已更新': 'Task updated', '待办已完成': 'Task completed',
  '已添加待办': 'Task added', '已创建关联待办': 'Linked task created', '已恢复': 'Restored', '已取消归档': 'Unarchived',
  '请填写至少一项待办': 'Enter at least one task.', '将这条待办移至回收站？': 'Move this task to Trash?',
  '要放弃未保存的待办修改吗？': 'Discard unsaved changes to this task?',
  '要放弃未保存的随笔修改吗？': 'Discard unsaved changes to this memo?',
  '请允许通知权限，或移除提醒后保存': 'Allow notifications or remove the reminder before saving.',
  '一次最多粘贴 150 项，请分段粘贴': 'Paste up to 150 items at a time.',
  '添加一项': 'Add item', '添加待办': 'Add task', '未完成': 'Open', '已完成': 'Completed',
  '重新打开待办': 'Reopen task', '完成整组待办': 'Complete checklist', '完成待办': 'Complete task',
  '未命名待办': 'Untitled task', '完成此项': 'Complete item', '删除此项': 'Remove item', '待办内容': 'Task description',
  '输入待办，回车添加下一项': 'Task · Enter to add',
  '还没有完成的待办': 'No completed tasks yet', '勾选完成后，可以在这里回顾。': 'Check off tasks to see them here.',
  '今天的清单已清空': 'All clear for today', '没有待安排的事项': 'No unscheduled tasks',
  '直接添加待办，或从随笔、笔记中提取下一步。': 'Add a task here or create one from a memo or note.',
  '选择提醒时间': 'Choose a reminder time', '选择未来的提醒时间': 'Choose a future reminder time',
  '待办提醒': 'Task reminder', '待办清单提醒': 'Checklist reminder',
  '请允许精确闹钟，以便准时提醒': 'Allow exact alarms to receive reminders on time.',
  '请允许通知权限后再设置提醒': 'Allow notifications to set reminders.',
  '无法启用系统通知': 'Could not enable notifications.',

  // Editor, categories and attachments
  '刚刚': 'Just now', '关闭设置': 'Close settings', '全选': 'Select all', '取消全选': 'Deselect all',
  '重命名分类': 'Rename category', '重命名': 'Rename', '＋ 新建分类': '＋ New category',
  '已取消插入':'Insertion cancelled',
  '查看大图':'View image', '放大':'Zoom in', '适应窗口':'Fit to screen', '上一张':'Previous image', '下一张':'Next image',
  '重新加载':'Reload', '正在读取图片…':'Loading image…', '图片无法显示':'Image cannot be displayed',
  '分类信息尚未同步完整，请同步后再试':'The category has not fully synced. Sync and try again.',
  '已归档的分类': 'Archived categories', '全部归档':'All archives', '归档分类':'Archive category', '恢复分类':'Restore category',
  '已归档分类':'Category archived', '已恢复分类':'Category restored', '这个分类里没有笔记':'No notes in this category',
  '该分类已归档，请先恢复分类':'This category is archived. Restore it first.',
  '分类和其中的笔记会移到归档，可整组恢复。关联待办和提醒不受影响。':'The category and its notes will move to the archive. You can restore them together. Linked tasks and reminders stay active.',
  '恢复分类和随它一起归档的笔记。单独归档的笔记仍留在归档中。':'Restore the category and the notes archived with it. Notes archived separately stay in the archive.',
  '输入分类名称': 'Enter a category name', '请换一个分类名称': 'Choose a different category name.',
  '分类已存在': 'That category already exists.', '较早版本': 'Earlier version', '恢复此版本': 'Restore version',
  '编辑主题文字': 'Edit topic', '输入中心主题': 'Enter a central topic.',
  '思维导图有未保存的更改，确定放弃吗？': 'Discard unsaved changes to this mind map?',
  '画板有未保存的更改，确定放弃吗？': 'Discard unsaved changes to this drawing?',
  '录音中…': 'Recording…', '录音不可用，可选择音频文件': 'Recording is unavailable. Choose an audio file instead.',
  '附件暂不可用': 'Attachment unavailable', '密码条目': 'Password entry', '复制密码': 'Copy password',
  '已复制': 'Copied', '绘图操作': 'Drawing actions', '导图操作': 'Mind map actions', '下载': 'Download',
  '单个文件不超过 5 MB': 'Files must be 5 MB or smaller.', '附件保存失败': 'Could not save the attachment.',
  '图片笔记':'Photo note',
  '请选择图片文件':'Choose an image file.', '图片无法读取，请换一张重试':'Could not read this image. Try a different one.',
  '相册可多选。超过 5 MB 的 JPEG、PNG、WebP 会尝试压缩副本，单张上限 32 MB。': 'Select multiple photos. We try to compress copies of JPEG, PNG and WebP files over 5 MB, up to 32 MB each.',
  '图片无法读取，可改用附件添加': 'Could not open this image. Try attaching it as a file.',
  '图片过大，请缩小后再插入': 'Image too large. Resize it before inserting.',
  '请先将网络图片保存到本机再插入': 'Save the image locally first.',
  '正在插入附件…': 'Inserting attachments…', '已插入压缩副本，原图不变': 'Inserted a compressed copy. Original unchanged.',
  '添加注释': 'Add caption', '图片注释': 'Image caption', '绘图加载失败': 'Could not load the drawing.',
  '请重新打开笔记': 'Reopen the note.', '绘图保存失败': 'Could not save the drawing.',
  '绘图超过 5 MB': 'The drawing exceeds 5 MB.',

  '内容冲突，另存副本': 'Conflict · Save a copy', '副本': 'Copy',
  '已另存为副本，原笔记已保留': 'Saved a copy and kept the original note.',
  '本机附加数据无法读取，请保留数据并检查备份。': 'Some local metadata could not be read. Keep this device’s data and check your backup.',
  // Offline data, sync and updates
  '正在同步…': 'Syncing…', '已同步': 'Synced', '同步失败': 'Sync failed', '同步密钥不匹配': 'Sync key mismatch',
  '请输入旧口令': 'Enter your old passphrase.', '旧笔记缺少解密盐值': 'The old notes are missing the decryption salt.',
  '旧口令错误': 'Incorrect old passphrase.', '请等待当前同步完成': 'Wait for sync to finish.',
  '请填写服务器、令牌和同步口令': 'Enter the server address, access token and sync passphrase.',
  '同步口令不匹配': 'The sync passphrase does not match.',
  '同步口令已变更，请重新打开应用': 'Sync passphrase changed. Reopen the app.',
  '同步口令已变更，请使用新口令重新连接': 'Sync passphrase changed. Reconnect with the new passphrase.',
  '服务器口令已更新，本机未切换。请保留本机数据，在同步设置中使用新口令重新连接。': 'The server passphrase changed. Keep your local data and reconnect in Sync settings with the new passphrase.',
  '请先确认当前连接，请勿同时更换服务器或访问令牌': 'Confirm the current connection first. Keep the same server and access token.',
  '数据校验失败，请检查本机与服务器的数据': 'Verification failed. Check the local and server data.',
  '新口令至少需要 8 个字符': 'Use at least 8 characters for the new passphrase.',
  '请先完成同步，确认本机没有待上传的内容': 'Finish syncing and make sure all local changes have uploaded.',
  '迁移中止，请检查服务端并在同步完成后重试': 'Migration stopped. Check the server and try again after syncing.',
  '请先同步最新数据': 'Sync the latest changes first.',
  '迁移期间数据已变化，请重新同步': 'Data changed during migration. Sync again.',
  '服务器缺少本机数据，已停止重置': 'The server is missing local data. Reset stopped.',
  '未能确认切换结果，请保留新口令，联网后检查同步状态': 'Could not confirm the reset. Keep the new passphrase and check sync when online.',
  '正在检查…': 'Checking…', '下载 Android 安装包': 'Download Android app', '查看 GitHub 版本': 'View on GitHub',
  '检查失败，请确认网络连接': 'Could not check for updates. Check your connection.',
  '无法打开下载页': 'Could not open the download page.',
  '请输入 GitHub 仓库地址或 owner/repo': 'Enter a GitHub repository URL or owner/repo.',
  '仓库暂无正式版本，或仓库不可访问': 'No release found or the repository is unavailable.',
  'GitHub 暂时限制检查频率，请稍后再试': 'GitHub rate limit reached. Try again later.',
  '重置同步口令':'Reset sync passphrase', '确认重置':'Confirm reset', '新口令（至少 8 个字符）':'New passphrase (at least 8 characters)', '再次输入新口令':'Repeat new passphrase',
  '本机会重新加密笔记、历史记录和附件。请先备份服务端数据，暂停其他设备的编辑，并保持联网。':'This device will re-encrypt notes, history and attachments. Back up the server first, pause edits on other devices and stay online.',
  '我已保存新口令，知道其他设备需要重新连接。':'I saved my new passphrase and understand that other devices must reconnect.',
  '两次口令不一致':'The passphrases do not match.', '请设置至少 8 个字符的新口令':'Use at least 8 characters.', '请等待当前同步完成后重试':'Wait for sync to finish and retry.',
  '正在同步并检查本机数据…':'Syncing and checking local data…', '正在切换同步口令…':'Changing sync passphrase…', '请先升级 Surge Docker 服务端':'Update the Surge Docker server first.',
  '同步口令已变更，请在设置中输入新口令并重新连接':'Passphrase changed. Enter the new one in Settings to reconnect.',
  '同步未完成，请检查网络和同步设置后重试':'Sync did not finish. Check your network and sync settings and try again.',
  '发现缺失的附件，已停止重置':'Missing attachment. Reset stopped.', '无法解密全部数据，已停止重置。请保留本机数据。':'Some data could not be decrypted. Reset stopped. Keep your local data.',

  '打开旧笔记':'Open old notes', '输入一次旧口令，完成迁移':'Enter your old passphrase to migrate your notes', '旧加密口令':'Old encryption passphrase', '迁移并打开':'Migrate and open',
  '笔记':'Notes', '全部笔记':'All notes', '随笔':'Memos', '发布':'Post', '记录此刻的想法…':'Capture a thought…', '编辑随笔':'Edit memo', '还没有随笔':'No memos yet', '搜索随笔':'Search memos', '无标题随笔':'Untitled memo', 'Ctrl / ⌘ + Enter 发布':'Ctrl / ⌘ + Enter to post', '删除这条随笔？':'Delete this memo?', '分类':'Categories', '新建分类':'New category', '新建分类…':'New category…', '离线可用':'Available offline', '仅本机':'On this device', '连接设置':'Connection settings', '立即同步':'Sync now', '设置':'Settings', '返回笔记':'Back to notes', '清空回收站':'Empty trash', '新建笔记':'New note', '搜索笔记':'Search notes', '搜索待办':'Search tasks', '切换列表和宫格':'Toggle list and grid', '切换为宫格':'Switch to grid', '切换为列表':'Switch to list', '分类筛选':'Filter categories', '还没有笔记':'No notes yet', '还没有归档笔记':'No archived notes yet', '还没有待办':'No tasks yet', '取消选择':'Cancel selection', '置顶':'Pin', '取消置顶':'Unpin', '归档':'Archive', '取消归档':'Unarchive', '移动到':'Move to', '恢复':'Restore', '删除':'Delete', '彻底删除':'Delete permanently', '内容类型':'Content type', '待办':'Tasks', '选择分类':'Select categories', '编辑':'Edit',
  '返回':'Back', '已保存在本机':'Saved on this device', '笔记背景':'Note background', '更多操作':'More actions', '标题':'Title', '内容':'Content', '开始记录…':'Start writing…', '创建思维笔记':'Create mind map', '插入内容':'Insert', '图片':'Image', '录音':'Recording', '绘图':'Drawing', '思维导图':'Mind map', '附件':'Attachment', '文字格式':'Formatting', '一级标题':'Heading 1', '二级标题':'Heading 2', '三级标题':'Heading 3', '粗体':'Bold', '斜体':'Italic', '下划线':'Underline', '删除线':'Strikethrough', '无序列表':'Bulleted list', '序号列表':'Numbered list', '减少缩进':'Decrease indent', '增加缩进':'Increase indent', '引用':'Quote', '分割线':'Divider', '左对齐':'Align left', '居中对齐':'Align center', '右对齐':'Align right', '表格':'Table', '返回插入工具':'Back to insert tools', '选择笔记背景':'Choose note background', '图片操作':'Image actions', '注释':'Caption', '绘画':'Draw', '调整大小':'Resize', '复制':'Copy', '编辑导图':'Edit mind map', '删除图片':'Delete image', '历史版本':'Version history', '移至回收站':'Move to trash', '恢复笔记':'Restore note', '返回编辑':'Back to editor',
  '外观':'Appearance', '毛玻璃效果':'Frosted glass', '语言':'Language', '主题':'Theme', '跟随系统':'System', '浅色':'Light', '深色':'Dark', '回收站':'Trash', '应用更新':'App updates', '当前版本':'Current version', '检查更新':'Check for updates', '打开下载页':'Open download page', '同步':'Sync', '未开启':'Off', '已开启':'On', '服务器地址':'Server address', '访问令牌':'Access token', '同步口令':'Sync passphrase', '连接并同步':'Connect and sync', '关闭同步':'Turn off sync', '分类名称':'Category name', '取消':'Cancel', '保存':'Save', '分类操作':'Category actions', '目标分类':'Destination category', '移动':'Move',
  '添加图片':'Add image', '从相册选择':'Choose from photos', '相册':'Photos', '拍照':'Camera', '编辑待办':'Edit task', '新建待办':'New task', '待办清单':'Task list', '清单标题':'List title', '＋ 添加一项':'＋ Add item', '在上方插入一项':'Insert item above', '收起待办':'Collapse task', '展开待办':'Expand task', '设置提醒':'Set reminder', '完成':'Done', '设置提醒时间':'Set reminder', '提醒时间':'Reminder time', '重复提醒':'Repeat', '不重复':'Never', '每天':'Daily', '每周':'Weekly', '每月':'Monthly', '每年':'Yearly', '农历':'Lunar calendar', '上个月':'Previous month', '下个月':'Next month', '一':'Mon', '二':'Tue', '三':'Wed', '四':'Thu', '五':'Fri', '六':'Sat', '日':'Sun', '选择提醒日期':'Choose reminder date', '移除提醒':'Remove reminder', '确定':'Confirm', '点击开始录音':'Tap to start recording', '开始':'Start', '结束并保存':'Stop and save', '选择音频':'Choose audio',
  '绘图编辑器':'Drawing editor', '撤销':'Undo', '前进':'Redo', '重做':'Redo', '保存绘图':'Save drawing', '自由绘图画布':'Drawing canvas', '黑色':'Black', '灰色':'Gray', '红色':'Red', '橙色':'Orange', '黄色':'Yellow', '绿色':'Green', '蓝色':'Blue', '紫色':'Purple', '更多颜色':'More colors', '画笔粗细':'Brush size', '绘图工具':'Drawing tools', '颜色':'Color', '铅笔':'Pencil', '毛笔':'Brush', '荧光笔':'Highlighter', '钢笔':'Pen', '橡皮':'Eraser', '粗细':'Size', '清空画布':'Clear canvas', '思维导图编辑器':'Mind map editor', '大纲':'Outline', '切换到思维导图':'Switch to mind map', '切换到大纲':'Switch to outline', '添加主题':'Add topic', '回到中心主题':'Center on root', '居中':'Center', '同级':'Sibling', '子级':'Child', '添加同级主题':'Add sibling topic', '添加子主题':'Add subtopic', '提升一级':'Outdent', '缩进一级':'Indent', '编辑文字':'Edit text', '删除主题':'Delete topic', '还没有历史版本':'No version history yet', '全部':'All', '未分类':'Uncategorized', '空白笔记':'Empty note', '未命名笔记':'Untitled note', '未命名思维笔记':'Untitled mind map', '思维笔记':'Mind map', '新主题':'New topic', '中心主题':'Central topic', '关闭':'Close', '白纸':'Paper', '米色':'Beige', '浅粉':'Pink', '浅绿':'Green', '浅蓝':'Blue', '浅紫':'Purple'
};
const attributes = ['title', 'aria-label', 'placeholder', 'data-placeholder'];
let language = localStorage.getItem('surge-language') === 'en' ? 'en' : 'zh-CN';
export const locale = () => language;

const patterns = [
  [/^(\d+) 组待办 · (\d+) 未完成$/, (_, total, open) => total + (total === '1' ? ' task' : ' tasks') + ' · ' + open + ' open'],
  [/^(\d+) 条随笔 · (\d+) 待整理$/, (_, total, inbox) => total + (total === '1' ? ' memo' : ' memos') + ' · ' + inbox + ' in inbox'],
  [/^(\d+) 条笔记$/, (_, n) => n + (n === '1' ? ' note' : ' notes')],
  [/^(\d+) 张图片$/, (_, n) => n + (n === '1' ? ' photo' : ' photos')],
  [/^(\d+) 条随笔$/, (_, n) => n + (n === '1' ? ' memo' : ' memos')],
  [/^(\d+) 组待办$/, (_, n) => n + (n === '1' ? ' task' : ' tasks')],
  [/^(\d+) 项内容$/, (_, n) => n + (n === '1' ? ' item' : ' items')],
  [/^(\d+) 条已归档$/, '$1 archived'],
  [/^已选(?:择)?\s*(\d+)\s*项$/, '$1 selected'],
  [/^(.+?)\s*\|\s*(\d+) 字$/, (_, date, n) => (date === '刚刚' ? 'Just now' : date) + ' · ' + n + (n === '1' ? ' character' : ' characters')],
  [/^操作“(.+)”分类$/, 'Manage category “$1”'],
  [/^清空回收站中的 (\d+) 项？$/, 'Permanently delete all $1 items in Trash?'],
  [/^彻底删除选中的 (\d+) 项？此操作无法撤销。$/, 'Permanently delete $1 selected items? This cannot be undone.'],
  [/^彻底删除“(.+)”？此操作无法撤销。$/, 'Permanently delete “$1”? This cannot be undone.'],
  [/^删除“(.+)”分类？其中的笔记会移到未分类。$/, 'Delete the category “$1”? Its notes will move to Uncategorized.'],
  [/^删除选中的 (\d+) 个分类？其中的笔记会移到未分类。$/, 'Delete $1 selected categories? Their notes will move to Uncategorized.'],
  [/^第 (\d+) 个主题$/, 'Topic $1'],
  [/^中心主题：(.+)$/, 'Central topic · $1'],
  [/^主题：(.+)$/, 'Topic · $1'],
  [/^大小 (\d+)%$/, 'Size $1%'],
  [/^最新版本：(.+)$/, 'Latest version $1'],
  [/^发现新版本 (.+)$/, 'Version $1 is available'],
  [/^已是最新版本（(.+)）$/, 'Up to date ($1)'],
  [/^检查失败（(\d+)）$/, 'Update check failed ($1)'],
  [/^正在校验并迁移笔记历史 · /, 'Verifying and migrating history · '],
  [/^正在校验并迁移附件 · /, 'Verifying and migrating attachments · '],
  [/^已重置同步口令，校验了 (\d+) 条历史记录和 (\d+) 个附件。其他设备请使用新口令重新连接。$/, 'Passphrase reset. Verified $1 history entries and $2 attachments. Reconnect other devices with the new passphrase.']
];

export function t(value) {
  if (language !== 'en' || typeof value !== 'string' || !/[\u3400-\u9fff]/.test(value)) return value;
  const source = value.trim();
  let translated = Object.hasOwn(translations, source) ? translations[source] : undefined;
  if (!translated) {
    const pattern = patterns.find(([expression]) => expression.test(source));
    if (!pattern) return value;
    translated = source.replace(...pattern);
  }
  return value.replace(source, () => translated);
}

// A label like "Redo" can stand for either 前进 or 重做. Remember the source
// on the exact text node or attribute instead of inferring it from English.
const originals = new WeakMap();
function localized(node, name, value) {
  const fields = originals.get(node);
  const previous = fields?.[name];
  const source = previous?.rendered === value ? previous.source : value;
  const rendered = t(source);
  if (rendered !== source) {
    if (!fields) originals.set(node, {});
    originals.get(node)[name] = { source, rendered };
  } else if (previous) delete fields[name];
  return rendered;
}

// These regions contain user strings. UI labels inside them are translated
// explicitly when rendered. Root placeholders remain available to translate.
const protectedContent = [
  '[data-user-content]', 'script', 'style', 'textarea', '#note-body', '#notes .note-card',
  '#todos', '#memo-list', '.folder-item', '.mobile-category-item', '#category-list',
  '#category-strip', '#note-folder-label', '#note-folder-options', '#move-folder',
  '#folder-manage-title', '.mindmap-map-node', '#history-list h3', '#history-list p'
].join(', ');

function translateNode(node, onlyAttribute) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (!node.parentElement || node.parentElement.closest(protectedContent)) return;
    const result = localized(node, 'text', node.data);
    if (node.data !== result) node.data = result;
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const protectedRoot = node.closest(protectedContent);
  if (protectedRoot && (protectedRoot !== node || node.hasAttribute('data-user-content'))) return;
  for (const attr of onlyAttribute ? [onlyAttribute] : attributes) {
    const value = node.getAttribute(attr);
    if (value === null) continue;
    const result = localized(node, attr, value);
    if (result !== value) node.setAttribute(attr, result);
  }
  if (!protectedRoot && !onlyAttribute) node.childNodes.forEach(child => translateNode(child));
}
export function setLanguage(value) {
  language = value === 'en' ? 'en' : 'zh-CN';
  localStorage.setItem('surge-language', language);
  document.documentElement.lang = language;
  document.title = language === 'en' ? 'Surge Notes' : 'Surge 笔记';
  document.getElementById('language-value').textContent = language === 'en' ? 'English' : '简体中文';
  const theme = localStorage.getItem('surge-theme') || 'system';
  document.getElementById('theme-value').textContent = t(({ system: '跟随系统', light: '浅色', dark: '深色' })[theme] || '跟随系统');
  translateNode(document.body);
}
export function initializePreferences() {
  setLanguage(language);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'characterData') translateNode(record.target);
      else if (record.type === 'attributes') translateNode(record.target, record.attributeName);
      else record.addedNodes.forEach(node => translateNode(node));
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: attributes });
  setTheme(localStorage.getItem('surge-theme') || 'system');
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
}
function applyTheme() {
  const preference = localStorage.getItem('surge-theme') || 'system';
  const dark = preference === 'dark' || (preference === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = dark ? '#18243a' : '#e6effb';
  const chrome = window.Capacitor?.Plugins?.SurgeAppearance;
  if (window.Capacitor?.isNativePlatform?.() && chrome?.setTheme) {
    chrome.setTheme({ dark }).catch(() => { /* Older hosts keep the system defaults. */ });
  }
}
export function setTheme(value) {
  const theme = ['system', 'light', 'dark'].includes(value) ? value : 'system';
  localStorage.setItem('surge-theme', theme);
  document.getElementById('theme-value').textContent = t(({ system: '跟随系统', light: '浅色', dark: '深色' })[theme]);
  applyTheme();
}
