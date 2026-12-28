import Foundation
import UserNotifications

// Exercise the very same date conversion and notification objects as the
// application, without opening an event store or scheduling a notification.
func nativeChecks() throws {
    let us = EventClock(zone:TimeZone(identifier:"America/New_York")!)
    func fields(_ day:String, _ time:String = "") -> EventFields {
        EventFields(title:"日程", day:day, time:time, location:"")
    }
    let spring = try us.interval(for:fields("2027-03-14"))
    let fall = try us.interval(for:fields("2027-11-07"))
    precondition(spring.duration == 23 * 3600 && fall.duration == 25 * 3600)
    precondition(us.day(spring.end) == "2027-03-15" && us.time(spring.end) == "00:00")
    let timed = try us.interval(for:fields("2028-02-29", "23:45"))
    precondition(timed.duration == 3600 && us.day(timed.end) == "2028-03-01")
    let existing = DateInterval(start:timed.start, duration:110 * 60)
    let moved = try us.interval(for:fields("2027-02-01","12:30"), previous:existing)
    precondition(moved.duration == existing.duration && us.time(moved.end) == "14:20")
    let days = DateInterval(start:spring.start, end:us.calendar.date(byAdding:.day, value:3, to:spring.start)!)
    let movedDays = try us.interval(for:fields("2027-11-06"), previous:days, wasAllDay:true)
    precondition(us.day(movedDays.end) == "2027-11-09")
    for invalid in [fields("2027-02-29"), fields("2027-03-14","02:30"), fields("2027-03-15","27:60")] {
        do {
            _ = try us.interval(for:invalid)
            preconditionFailure("Invalid time must be rejected")
        } catch CalendarFailure.invalidTime {}
    }
    let id = UUID()
    precondition(SystemCalendar.linkedTask(URL(string:"surge-notes://task/" + id.uuidString)!) == id.uuidString.lowercased())
    precondition(SystemCalendar.linkedTask(URL(string:"surge-notes://task/not-a-uuid")!) == nil)
    precondition(SystemCalendar.linkedTask(URL(string:"https://task/" + id.uuidString)!) == nil)
    precondition(!LocalSite.isPage(URL(string:"https://localhost/index.html")))
    precondition(!LocalSite.isPage(URL(string:"surgenotes://localhost/other.html")))
    precondition(LocalSite.isPage(LocalSite.home))
    let alarm = DesktopAlarm(task:id, when:Int64(timed.start.timeIntervalSince1970 * 1000), title:"测试", body:"提醒")
    let trigger = alarm.request().trigger as! UNCalendarNotificationTrigger
    precondition(trigger.dateComponents.date == timed.start)
    print("PASS Swift DST, leap day, all-day, custom duration, notification trigger and app URL guards")
}
