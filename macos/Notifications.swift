import AppKit
import UserNotifications

struct DesktopAlarm: Decodable {
    let task: UUID
    let when: Int64
    let title: String
    let body: String

    var identifier: String { "surge.todo.\(task.uuidString.lowercased()).\(when)" }
    var date: Date { Date(timeIntervalSince1970: Double(when) / 1000) }

    func request() -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.userInfo = ["task":task.uuidString.lowercased()]
        content.sound = .default
        // The stored alarm is an instant. Do not reinterpret it as the
        // local plan time when the Mac changes its time zone.
        var utc = Calendar(identifier:.gregorian)
        utc.timeZone = TimeZone(secondsFromGMT:0)!
        let parts = utc.dateComponents([.calendar,.timeZone,.year,.month,.day,.hour,.minute,.second], from:date)
        let trigger = UNCalendarNotificationTrigger(dateMatching:parts, repeats:false)
        return UNNotificationRequest(identifier:identifier, content:content, trigger:trigger)
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    func applicationWillFinishLaunching(_ notification: Notification) {
        #if !MAC_TEST
        UNUserNotificationCenter.current().delegate = self
        #endif
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                   withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                   withCompletionHandler completionHandler: @escaping () -> Void) {
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let value = response.notification.request.content.userInfo["task"] as? String,
           let id = UUID(uuidString:value) {
            Task { @MainActor in
                self.window?.makeKeyAndOrderFront(nil)
                self.dispatch("task", id.uuidString.lowercased())
            }
        }
        completionHandler()
    }

    func handleNotifications(_ request:[String:Any]) async throws -> [String:Any] {
        let center = UNUserNotificationCenter.current()
        if request["method"] as? String == "requestNotifications" {
            _ = try await center.requestAuthorization(options:[.alert, .sound])
        }
        let status = await center.notificationSettings().authorizationStatus
        let allowed = status == .authorized || status == .provisional
        if allowed && request["method"] as? String == "replaceNotifications" {
            let data = try JSONSerialization.data(withJSONObject:request["alarms"] ?? [])
            let alarms = try JSONDecoder().decode([DesktopAlarm].self, from:data)
            let pending = await center.pendingNotificationRequests()
            let old = Dictionary(uniqueKeysWithValues:pending.filter { $0.identifier.hasPrefix("surge.todo.") }.map { ($0.identifier, $0) })
            let desired = alarms.filter { $0.date > Date() }.prefix(60)
            let retired = Set(old.keys).subtracting(desired.map { $0.identifier })
            if !retired.isEmpty { center.removePendingNotificationRequests(withIdentifiers:Array(retired)) }
            for alarm in desired {
                if let prior = old[alarm.identifier], prior.content.title == alarm.title, prior.content.body == alarm.body { continue }
                try await center.add(alarm.request())
            }
        }
        return ["display":allowed ? "granted" : status == .notDetermined ? "prompt" : "denied"]
    }
}
