import AppKit

extension AppDelegate {
    @objc func command(_ item: NSMenuItem) {
        window.makeKeyAndOrderFront(nil)
        if let name = item.representedObject as? String { dispatch(name) }
    }

    func makeMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = bar.addItem(withTitle:title, action:nil, keyEquivalent:"")
            let result = NSMenu(title:title)
            item.submenu = result
            return result
        }
        func action(_ menu:NSMenu, _ title:String, _ name:String, _ key:String, _ modifiers:NSEvent.ModifierFlags = .command) {
            let item = menu.addItem(withTitle:title, action:#selector(command(_:)), keyEquivalent:key)
            item.target = self
            item.representedObject = name
            item.keyEquivalentModifierMask = modifiers
        }
        let app = menu("Surge Notes")
        app.addItem(withTitle:tr("关于 Surge 笔记", "About Surge Notes"), action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent:"")
        app.addItem(.separator())
        action(app, tr("设置…","Settings…"), "settings", ",")
        action(app, tr("Apple 日历同步…","Apple Calendar Sync…"), "calendar", ",", [.command,.shift])
        app.addItem(.separator())
        app.addItem(withTitle:tr("隐藏 Surge 笔记","Hide Surge Notes"), action:#selector(NSApplication.hide(_:)), keyEquivalent:"h")
        app.addItem(withTitle:tr("隐藏其他应用","Hide Others"), action:#selector(NSApplication.hideOtherApplications(_:)), keyEquivalent:"h").keyEquivalentModifierMask = [.option,.command]
        app.addItem(withTitle:tr("全部显示","Show All"), action:#selector(NSApplication.unhideAllApplications(_:)), keyEquivalent:"")
        app.addItem(.separator())
        app.addItem(withTitle:tr("退出 Surge 笔记","Quit Surge Notes"), action:#selector(NSApplication.terminate(_:)), keyEquivalent:"q")

        let file = menu(tr("文件","File"))
        action(file, tr("新建笔记","New Note"), "newNote", "n")
        action(file, tr("新建待办","New Task"), "newTask", "n", [.command,.shift])
        action(file, tr("快速记录","Quick Capture"), "capture", "m", [.command,.shift])
        file.addItem(.separator())
        action(file, tr("立即同步","Sync Now"), "sync", "r", [.command,.shift])
        file.addItem(withTitle:tr("关闭窗口","Close Window"), action:#selector(NSWindow.performClose(_:)), keyEquivalent:"w")

        let edit = menu(tr("编辑","Edit"))
        edit.addItem(withTitle:tr("撤销","Undo"), action:Selector(("undo:")), keyEquivalent:"z")
        edit.addItem(withTitle:tr("重做","Redo"), action:Selector(("redo:")), keyEquivalent:"z").keyEquivalentModifierMask = [.command,.shift]
        edit.addItem(.separator())
        for (zh, en, key, selector) in [("剪切","Cut","x","cut:"), ("拷贝","Copy","c","copy:"),
            ("粘贴","Paste","v","paste:"), ("全选","Select All","a","selectAll:")] {
            edit.addItem(withTitle:tr(zh,en), action:Selector(selector), keyEquivalent:key)
        }
        edit.addItem(.separator())
        action(edit, tr("搜索","Search"), "search", "f")

        let view = menu(tr("显示","View"))
        for (zh, en, id, key) in [("全部笔记","All Notes","notes","1"), ("随笔","Memos","memos","2"),
            ("今天的待办","Today’s Tasks","todos","3"), ("周历","Week","week","4"), ("月历","Month","month","5")] {
            action(view, tr(zh,en), id, key)
        }
        view.addItem(.separator())
        view.addItem(withTitle:tr("切换全屏","Toggle Full Screen"), action:#selector(NSWindow.toggleFullScreen(_:)), keyEquivalent:"f").keyEquivalentModifierMask = [.control,.command]

        let windows = menu(tr("窗口","Window"))
        windows.addItem(withTitle:tr("最小化","Minimize"), action:#selector(NSWindow.performMiniaturize(_:)), keyEquivalent:"m")
        windows.addItem(withTitle:tr("缩放","Zoom"), action:#selector(NSWindow.performZoom(_:)), keyEquivalent:"")
        windows.addItem(withTitle:tr("前置所有窗口","Bring All to Front"), action:#selector(NSApplication.arrangeInFront(_:)), keyEquivalent:"")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        for (zh, en, id) in [("新建笔记","New Note","newNote"), ("快速记录","Quick Capture","capture"),
                             ("新建待办","New Task","newTask"), ("今天的待办","Today’s Tasks","todos")] {
            let item = menu.addItem(withTitle:tr(zh,en), action:#selector(command(_:)), keyEquivalent:"")
            item.target = self
            item.representedObject = id
        }
        return menu
    }
}
