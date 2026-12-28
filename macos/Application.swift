import AppKit
import WebKit
import EventKit

@main
struct SurgeApplication {
    @MainActor
    static func main() {
        let application = NSApplication.shared
        let delegate = AppDelegate()
        application.delegate = delegate
        #if MAC_TEST
        application.setActivationPolicy(.accessory)
        #else
        application.setActivationPolicy(.regular)
        #endif
        withExtendedLifetime(delegate) { application.run() }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply {
    var window: NSWindow!
    var web: WKWebView!
    private let calendar = SystemCalendar()
    private var english = false
    private var ready = false
    private var deferred: [(String,String)] = []
    private var preparingToQuit = false
    private var changeWork: DispatchWorkItem?
    func tr(_ zh: String, _ en: String) -> String { english ? en : zh }

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenus()
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(LocalSite(), forURLScheme: LocalSite.home.scheme!)
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "surgeMac")
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.preferences.inactiveSchedulingPolicy = .throttle
        #if MAC_TEST
        configuration.preferences.inactiveSchedulingPolicy = .none
        configuration.websiteDataStore = testWebsiteDataStore()
        #else
        configuration.websiteDataStore = .default()
        #endif
        let frame = NSRect(x:0, y:0, width:1160, height:775)
        web = WKWebView(frame:frame, configuration:configuration)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.underPageBackgroundColor = NSColor.windowBackgroundColor
        web.allowsBackForwardNavigationGestures = false
        window = NSWindow(contentRect:frame, styleMask:[.titled, .resizable, .closable, .miniaturizable],
                          backing:.buffered, defer:false)
        window.contentMinSize = NSSize(width:830, height:540)
        window.isReleasedWhenClosed = false
        window.title = "Surge 笔记"
        window.contentView = web
        window.center()
        window.tabbingMode = .disallowed
        #if MAC_TEST
        startDesktopChecks(self)
        #else
        window.setFrameAutosaveName("SurgeNotesWorkspace")
        window.makeKeyAndOrderFront(nil)
        NotificationCenter.default.addObserver(self, selector:#selector(calendarChanged),
                                               name:.EKEventStoreChanged, object:nil)
        #endif
        web.load(URLRequest(url:LocalSite.home))
    }

    @objc private func calendarChanged() {
        // EventKit delivers bursts when a cloud account refreshes.
        changeWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.dispatch("calendarChanged") }
        changeWork = work
        DispatchQueue.main.asyncAfter(deadline:.now() + 0.65, execute:work)
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if ready { dispatch("activate") }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window?.makeKeyAndOrderFront(nil)
        return true
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        if let id = urls.compactMap(SystemCalendar.linkedTask).first {
            window?.makeKeyAndOrderFront(nil)
            dispatch("task", id)
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard ready, !preparingToQuit else { return preparingToQuit ? .terminateLater : .terminateNow }
        preparingToQuit = true
        web.callAsyncJavaScript("return await window.surgeMacCommand('quit')", arguments:[:], in:nil, in:.page) { [weak self] result in
            guard let self else { sender.reply(toApplicationShouldTerminate:true); return }
            self.preparingToQuit = false
            if case .success(let value) = result, value as? Bool == true {
                sender.reply(toApplicationShouldTerminate:true)
                return
            }
            self.window.makeKeyAndOrderFront(nil)
            let alert = NSAlert()
            alert.messageText = self.tr("还有未完成的操作", "You have unfinished work")
            alert.informativeText = self.tr("退出可能丢失尚未保存的内容。可以返回继续编辑。", "Quitting may discard unsaved changes. You can return to finish editing.")
            alert.addButton(withTitle:self.tr("继续编辑", "Keep Editing"))
            alert.addButton(withTitle:self.tr("仍然退出", "Quit Anyway"))
            sender.reply(toApplicationShouldTerminate:alert.runModal() == .alertSecondButtonReturn)
        }
        return .terminateLater
    }

    func dispatch(_ name:String, _ detail:String = "") {
        guard ready else {
            if deferred.count < 20 { deferred.append((name,detail)) }
            return
        }
        web.callAsyncJavaScript("return await window.surgeMacCommand(name, detail)",
            arguments:["name":name, "detail":detail], in:nil, in:.page) { result in
            if case .success(let handled) = result, handled as? Bool == false { NSSound.beep() }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.webView === web,
              LocalSite.isPage(message.frameInfo.request.url), LocalSite.isPage(web.url),
              let request = message.body as? [String:Any], let method = request["method"] as? String else {
            replyHandler(nil,"Invalid desktop request")
            return
        }
        switch method {
        case "appearance":
            let next = request["english"] as? Bool == true
            if next != english {
                english = next
                window.title = tr("Surge 笔记", "Surge Notes")
                makeMenus()
            }
            window.appearance = NSAppearance(named:request["dark"] as? Bool == true ? .darkAqua : .aqua)
            replyHandler([:],nil)
        case "ready":
            ready = true
            replyHandler([:],nil)
            for (name,detail) in deferred { dispatch(name,detail) }
            deferred.removeAll()
        case "notificationSettings":
            NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.Notifications-Settings.extension")!)
            replyHandler([:],nil)
        #if !MAC_TEST
        case "notificationStatus", "requestNotifications", "replaceNotifications":
            Task {
                do { replyHandler(try await handleNotifications(request), nil) }
                catch { replyHandler(nil, "System notifications unavailable") }
            }
        #endif
        case "privacy":
            NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")!)
            replyHandler([:],nil)
        case "openCalendar":
            if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier:"com.apple.iCal") {
                NSWorkspace.shared.openApplication(at:app, configuration:.init())
            }
            replyHandler([:],nil)
        default:
            #if MAC_TEST
            testCalendarRequest(request) { replyHandler($0, nil) }
            #else
            calendar.handle(request) { replyHandler($0, nil) }
            #endif
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        webView.load(URLRequest(url:LocalSite.home))
    }
}
