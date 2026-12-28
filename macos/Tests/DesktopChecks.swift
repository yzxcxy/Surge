import AppKit
import WebKit

@MainActor private var fakeEvents = [[String:Any]]()
@MainActor private var fakeEnabled = false
@MainActor private var fakeID = ""
@MainActor private var didAuthorize = false
@MainActor private var denyOnce = true
@MainActor private var reads = 0
@MainActor private var writes = 0
@MainActor private var alertsAllowed = false
@MainActor private var alarms = [[String:Any]]()

// This file is only compiled into the separate ephemeral test application.
// The real EventKit adapter never runs during these tests.
@MainActor
func testCalendarRequest(_ input:[String:Any], reply:@escaping ([String:Any]) -> Void) {
    func status() -> [String:Any] { ["calendar":fakeID, "enabled":fakeEnabled, "authorized":didAuthorize] }
    switch input["method"] as? String {
    case "notificationStatus": reply(["display":alertsAllowed ? "granted" : "prompt"])
    case "requestNotifications":
        alertsAllowed = true
        reply(["display":"granted"])
    case "replaceNotifications":
        precondition(alertsAllowed)
        alarms = input["alarms"] as! [[String:Any]]
        for alarm in alarms {
            let value = try! JSONDecoder().decode(DesktopAlarm.self, from:JSONSerialization.data(withJSONObject:alarm))
            precondition(value.request().content.title == value.title)
        }
        reply(["display":"granted"])
    case "status": reply(status())
    case "authorize":
        if denyOnce {
            denyOnce = false
            reply(["error":"permission"])
            return
        }
        didAuthorize = true
        reply(["sources":[["name":"测试账户","id":"a","local":true]]])
    case "enable":
        precondition(didAuthorize)
        fakeEnabled = true
        fakeID = "isolated-fixture"
        reply(status())
    case "pause":
        fakeEnabled = false
        reply(status())
    case "snapshot":
        precondition(fakeEnabled && input["calendar"] as? String == fakeID)
        reads += 1
        reply(["events":fakeEvents, "calendar":fakeID, "name":"Surge", "account":"我的 Mac 上",
               "start":"2020-01-01", "end":"2050-01-01", "token":"test-token"])
    case "apply":
        precondition(fakeEnabled && input["token"] as? String == "test-token")
        var saved = [String:[String:Any]]()
        for change in input["changes"] as! [[String:Any]] {
            writes += 1
            let old = change["previous"] as! String, task = change["task"] as! String
            let id = old.isEmpty ? UUID().uuidString : old
            fakeEvents.removeAll { $0["id"] as? String == id }
            if let fields = change["fields"] as? [String:Any] {
                let event:[String:Any] = ["id":id,"task":task,"external":id,"fields":fields,"stamp":writes]
                fakeEvents.append(event)
                saved[task] = event
            }
        }
        reply(["saved":saved])
    case "testData":
        if let events = input["events"] as? [[String:Any]] { fakeEvents = events }
        reply(["events":fakeEvents,"reads":reads,"writes":writes,"authorized":didAuthorize,"alarms":alarms,"alertsAllowed":alertsAllowed])
    case "snapshotPNG":
        let name = input["name"] as! String
        let config = WKSnapshotConfiguration()
        config.afterScreenUpdates = false
        (NSApp.delegate as! AppDelegate).web.takeSnapshot(with:config) { image, error in
            guard let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data:tiff),
                  let png = rep.representation(using:.png, properties:[:]) else { exit(6) }
            print("PNG \(name) \(png.base64EncodedString())")
            reply([:])
        }
    default: reply(["error":"Unexpected test request"])
    }
}

@MainActor
func testWebsiteDataStore() -> WKWebsiteDataStore {
    let id = UUID(uuidString:ProcessInfo.processInfo.environment["SURGE_TEST_STORE"]!)!
    return WKWebsiteDataStore(forIdentifier:id)
}

@MainActor
func startDesktopChecks(_ controller:AppDelegate) {
    try! nativeChecks()
    let items = NSApp.mainMenu!.items.flatMap { $0.submenu?.items ?? [] }
    for (name, key, shift) in [
        ("notes", "1", false), ("memos", "2", false), ("todos", "3", false),
        ("week", "4", false), ("month", "5", false), ("newTask", "n", true),
        ("newNote", "n", false), ("capture", "m", true), ("search", "f", false),
        ("sync", "r", true), ("settings", ",", false), ("calendar", ",", true)
    ] {
        let item = items.first { $0.representedObject as? String == name }
        precondition(item?.keyEquivalent == key && item?.target === controller)
        precondition(item?.keyEquivalentModifierMask == (shift ? [.shift, .command] : [.command]))
        precondition(item?.action == #selector(AppDelegate.command(_:)))
    }
    precondition(controller.applicationDockMenu(NSApp)?.items.count == 4)
    print("PASS AppKit menu targets, actions, 12 keyboard bindings, 4 Dock commands")
    controller.window.ignoresMouseEvents = true
    controller.window.alphaValue = 0.01
    controller.window.orderFrontRegardless()
    let environment = ProcessInfo.processInfo.environment
    let log = WKUserScript(source:"""
        window.failures = [];
        addEventListener('error', e => failures.push(e.message || e.target?.src || 'load error'), true);
        addEventListener('unhandledrejection', e => failures.push(String(e.reason)));
        console.error = (...values) => failures.push(values.join(' '));
        """, injectionTime:.atDocumentStart, forMainFrameOnly:true)
    controller.web.configuration.userContentController.addUserScript(log)
    let script = try! String(contentsOf:Bundle.main.url(forResource:"desktop", withExtension:"js")!, encoding:.utf8)
    let arguments = ["stage":environment["SURGE_TEST_STAGE"]!, "base":environment["SURGE_TEST_BASE"]!,
                     "token":environment["SURGE_TEST_TOKEN"]!]
    DispatchQueue.main.asyncAfter(deadline:.now() + 1.0) {
        controller.web.callAsyncJavaScript(script, arguments:arguments, in:nil, in:.page) { result in
            switch result {
            case .success(let value):
                print(value)
                if environment["SURGE_TEST_STAGE"] == "reopen" {
                    let data = controller.web.configuration.websiteDataStore
                    data.removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince:.distantPast) { exit(0) }
                } else { exit(0) }
            case .failure(let error): print((error as NSError).userInfo); exit(1)
            }
        }
    }
    DispatchQueue.main.asyncAfter(deadline:.now() + 35) { print("Mac integration test timeout"); exit(2) }
}
