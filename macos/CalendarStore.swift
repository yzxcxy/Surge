import Foundation
import EventKit
import CoreGraphics

// Only these four fields cross the app/calendar boundary. A civil day and
// wall time have the same meaning here as in the shared Surge planner.
struct EventFields: Codable, Equatable {
    let title: String
    let day: String
    let time: String
    let location: String
}

struct EventClock {
    let calendar: Calendar
    init(zone: TimeZone = .current) {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = zone
        calendar = gregorian
    }
    func day(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }
    func time(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour!, parts.minute!)
    }
    func interval(for fields: EventFields, previous: DateInterval? = nil, wasAllDay: Bool = false) throws -> DateInterval {
        let date = fields.day.split(separator: "-").compactMap { Int($0) }
        let clock = fields.time.isEmpty ? [0, 0] : fields.time.split(separator: ":").compactMap { Int($0) }
        guard date.count == 3, clock.count == 2, (1...9999).contains(date[0]),
              let start = calendar.date(from: DateComponents(year: date[0], month: date[1], day: date[2],
                                                            hour: clock[0], minute: clock[1])),
              day(start) == fields.day, fields.time.isEmpty || time(start) == fields.time else {
            // A skipped local time during the spring DST transition must
            // never silently move a task to a different time.
            throw CalendarFailure.invalidTime
        }
        if fields.time.isEmpty {
            var days = 1
            if let previous, wasAllDay {
                days = max(1, calendar.dateComponents([.day], from: previous.start, to: previous.end).day ?? 1)
            }
            let midnight = calendar.startOfDay(for: start)
            guard let end = calendar.date(byAdding: .day, value: days, to: midnight) else { throw CalendarFailure.invalidTime }
            return DateInterval(start: midnight, end: end)
        }
        let oldDuration = previous?.duration ?? 0
        let duration = !wasAllDay && oldDuration > 0 ? oldDuration : 3600
        return DateInterval(start: start, duration: duration)
    }
}

enum CalendarFailure: String, Error {
    case permission, noAccount, missingCalendar, readOnly, paused, staleEvent, invalidTime, invalidInput, calendarError
}

private struct CalendarRow: Codable, Equatable {
    let id: String
    let external: String
    let task: String
    let stamp: Double
    let fields: EventFields?
}

private struct CalendarEdit: Decodable {
    let task: String
    let previous: String
    let fields: EventFields?  // nil only after a positive user decision to remove
}

private struct CalendarRequest: Decodable {
    let method: String
    let source: String?
    let calendar: String?
    let known: [String]?
    let changes: [CalendarEdit]?
    let token: String?
}

// All EKObjects stay on one serial queue and belong to the same event store.
// In particular a permissions check or a paused app never scans any events.
final class SystemCalendar {
    private let queue = DispatchQueue(label: "org.surge.notes.mac.eventkit", qos: .userInitiated)
    private lazy var store = EKEventStore()
    private let preferences = UserDefaults.standard
    private var calendarID: String { preferences.string(forKey: "SurgeCalendarID") ?? "" }
    private var enabled: Bool { preferences.bool(forKey: "SurgeCalendarEnabled") }
    private var authorized: Bool { EKEventStore.authorizationStatus(for: .event) == .fullAccess }
    private var snapshot = [String: CalendarRow]()
    private var token = ""
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    func handle(_ input: [String:Any], reply: @escaping ([String:Any]) -> Void) {
        guard let data = try? JSONSerialization.data(withJSONObject: input),
              let request = try? decoder.decode(CalendarRequest.self, from: data) else {
            reply(["error":"invalidInput"])
            return
        }
        func finish(_ result: [String:Any]) { DispatchQueue.main.async { reply(result) } }
        queue.async { [self] in
            if request.method == "authorize" && !authorized {
                store.requestFullAccessToEvents { granted, _ in
                    self.queue.async {
                        if granted && self.authorized { finish(self.accounts()) }
                        else { finish(["error":"permission"]) }
                    }
                }
                return
            }
            do { finish(try perform(request)) }
            catch let failure as CalendarFailure { finish(["error":failure.rawValue]) }
            catch { finish(["error":"calendarError"]) }
        }
    }

    private func status() -> [String:Any] {
        ["enabled":enabled, "calendar":calendarID, "authorized":authorized]
    }

    private func eligible(_ source: EKSource) -> Bool {
        [.local, .calDAV, .exchange].contains(source.sourceType)
    }
    private func accounts() -> [String:Any] {
        let sources = store.sources.filter(eligible).sorted {
            if ($0.sourceType == .local) != ($1.sourceType == .local) { return $0.sourceType == .local }
            return $0.title.localizedCompare($1.title) == .orderedAscending
        }
        guard !sources.isEmpty else { return ["error":"noAccount"] }
        return ["sources":sources.map { ["id":$0.sourceIdentifier, "name":$0.title, "local":$0.sourceType == .local] as [String:Any] }]
    }

    private func boundCalendar() throws -> EKCalendar {
        guard !calendarID.isEmpty, let calendar = store.calendar(withIdentifier: calendarID) else {
            throw CalendarFailure.missingCalendar
        }
        guard calendar.allowsContentModifications else { throw CalendarFailure.readOnly }
        return calendar
    }

    private func perform(_ request: CalendarRequest) throws -> [String:Any] {
        if request.method == "status" { return status() }
        if request.method == "pause" {
            preferences.set(false, forKey:"SurgeCalendarEnabled")
            snapshot.removeAll()
            token = ""
            return status()
        }
        guard authorized else { throw CalendarFailure.permission }
        switch request.method {
        case "authorize": return accounts()
        case "enable":
            guard request.calendar == calendarID else { throw CalendarFailure.staleEvent }
            if let sourceID = request.source {
                // Only create a fresh calendar. Never adopt a same-named
                // personal calendar, even if a cloud account was removed.
                guard calendarID.isEmpty || store.calendar(withIdentifier: calendarID) == nil else { throw CalendarFailure.staleEvent }
                guard let source = store.source(withIdentifier: sourceID), eligible(source) else { throw CalendarFailure.noAccount }
                let titles = Set(source.calendars(for: .event).map { $0.title })
                var title = "Surge", number = 1
                while titles.contains(title) { number += 1; title = "Surge \(number)" }
                let calendar = EKCalendar(for: .event, eventStore: store)
                calendar.source = source
                calendar.title = title
                calendar.cgColor = CGColor(red: 0.24, green: 0.42, blue: 0.68, alpha: 1)
                try store.saveCalendar(calendar, commit: true)
                preferences.set(calendar.calendarIdentifier, forKey:"SurgeCalendarID")
            }
            _ = try boundCalendar()
            preferences.set(true, forKey:"SurgeCalendarEnabled")
            return status()
        case "snapshot", "apply":
            guard enabled, request.calendar == calendarID else { throw CalendarFailure.paused }
            let calendar = try boundCalendar()
            if request.method == "snapshot" { return try read(calendar, known:request.known ?? []) }
            guard request.token == token, !token.isEmpty, let edits = request.changes else { throw CalendarFailure.staleEvent }
            token = ""
            defer { snapshot.removeAll() }
            do { return try apply(edits, to:calendar) }
            catch { store.reset(); throw error }
        default: throw CalendarFailure.invalidInput
        }
    }

    private func row(_ event: EKEvent, clock: EventClock) -> CalendarRow {
        let id = event.calendarItemIdentifier
        // Ignore meetings, invitations, cancelled events and all series,
        // including detached instances. Never send meeting updates.
        guard event.calendar?.calendarIdentifier == calendarID, !event.hasRecurrenceRules, !event.isDetached,
              !event.hasAttendees, event.organizer?.isCurrentUser != false, event.status != .canceled,
              let start = event.startDate, let end = event.endDate, end >= start else {
            return CalendarRow(id:id, external:"", task:"", stamp:0, fields:nil)
        }
        let title = (event.title ?? "").components(separatedBy:.newlines).joined(separator:" ").trimmingCharacters(in:.whitespaces)
        let location = (event.location ?? "").components(separatedBy:.newlines).joined(separator:" ").trimmingCharacters(in:.whitespaces)
        let task = event.url.flatMap(Self.linkedTask) ?? ""
        let fields = title.isEmpty || title.utf8.count > 24000 || location.utf8.count > 24000 ? nil :
            EventFields(title:title, day:clock.day(start), time:event.isAllDay ? "" : clock.time(start), location:location)
        return CalendarRow(id:id, external:event.calendarItemExternalIdentifier ?? "", task:task,
                           stamp:event.lastModifiedDate?.timeIntervalSince1970 ?? 0, fields:fields)
    }
    static func linkedTask(_ url: URL) -> String? {
        guard url.scheme == "surge-notes", url.host == "task", url.query == nil, url.fragment == nil,
              url.path == "/" + url.lastPathComponent, let uuid = UUID(uuidString:url.lastPathComponent) else { return nil }
        return uuid.uuidString.lowercased()
    }

    private func json<T:Encodable>(_ value:T) throws -> Any {
        try JSONSerialization.jsonObject(with: encoder.encode(value))
    }

    private func read(_ calendar: EKCalendar, known: [String]) throws -> [String:Any] {
        let clock = EventClock()
        let today = clock.calendar.startOfDay(for:Date())
        let start = clock.calendar.date(byAdding:.year, value:-1, to:today)!
        let end = clock.calendar.date(byAdding:.year, value:2, to:today)!
        // EventKit limits a range predicate to four years. Discover three
        // years, then follow linked items by ID even if moved out of range.
        let predicate = store.predicateForEvents(withStart:start, end:end, calendars:[calendar])
        var rows = [String:CalendarRow]()
        for event in store.events(matching:predicate) {
            rows[event.calendarItemIdentifier] = row(event, clock:clock)
        }
        for id in Set(known) where rows[id] == nil {
            if let event = store.calendarItem(withIdentifier:id) as? EKEvent {
                rows[id] = row(event, clock:clock)
            }
        }
        snapshot = rows
        token = UUID().uuidString
        return ["calendar":calendarID, "name":calendar.title, "account":calendar.source?.title ?? "",
                "start":clock.day(start), "end":clock.day(end), "token":token,
                "events":try json(rows.values.sorted { $0.id < $1.id })]
    }

    private func apply(_ edits: [CalendarEdit], to calendar: EKCalendar) throws -> [String:Any] {
        let clock = EventClock()
        var saved = [String:EKEvent]()
        var used = Set<String>()
        var tasks = Set<String>()
        for edit in edits {
            guard UUID(uuidString:edit.task) != nil, tasks.insert(edit.task).inserted else { throw CalendarFailure.invalidInput }
            let event: EKEvent
            let prior: EventFields?
            if edit.previous.isEmpty {
                guard edit.fields != nil else { throw CalendarFailure.invalidInput }
                event = EKEvent(eventStore:store)
                event.calendar = calendar
                event.url = URL(string:"surge-notes://task/" + edit.task)
                prior = nil
            } else {
                guard used.insert(edit.previous).inserted, let before = snapshot[edit.previous], before.fields != nil,
                      let latest = store.calendarItem(withIdentifier:edit.previous) as? EKEvent,
                      latest.calendar.calendarIdentifier == calendarID, row(latest, clock:clock) == before else {
                    throw CalendarFailure.staleEvent
                }
                event = latest
                prior = before.fields
            }
            guard let fields = edit.fields else {
                try store.remove(event, span:.thisEvent, commit:false)
                continue
            }
            guard !fields.title.isEmpty, fields.title.utf8.count <= 24000,
                  fields.location.utf8.count <= 24000 else { throw CalendarFailure.invalidInput }
            if fields.title != prior?.title { event.title = fields.title }
            if fields.location != prior?.location { event.location = fields.location.isEmpty ? nil : fields.location }
            if fields.day != prior?.day || fields.time != prior?.time {
                let previous = prior == nil ? nil : DateInterval(start:event.startDate, end:event.endDate)
                let span = try clock.interval(for:fields, previous:previous, wasAllDay:event.isAllDay)
                event.isAllDay = fields.time.isEmpty
                event.startDate = span.start
                event.endDate = span.end
            }
            try store.save(event, span:.thisEvent, commit:false)
            saved[edit.task] = event
        }
        try store.commit()
        return ["saved":try json(saved.mapValues { row($0, clock:clock) })]
    }
}
