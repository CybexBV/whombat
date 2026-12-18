import SwiftUI
import WidgetKit

/// Saved calm status written by the main app into the shared App Group (`group.com.whombat.mobile`).
/// The widget never fetches on its own: it stores the status timestamp and formats the “as of” label
/// when drawing (“as of 14:05” today, “as of yesterday 23:50”, or “as of 21 Nov” for older dates).
private struct StatusWidgetSnapshot: Decodable {
  let applianceId: String?
  let source: String?
  let boxName: String
  let status: String
  let tone: String
  let timeZone: String?
  let updatedAt: Double
  let locale: String?
  let labels: Labels?

  struct Labels: Decodable {
    let asOfTemplate: String
    let asOfYesterdayTemplate: String
  }

  private static let utcCalendar: Calendar = {
    var cal = Calendar(identifier: .gregorian)
    if let utc = TimeZone(secondsFromGMT: 0) {
      cal.timeZone = utc
    }
    return cal
  }()

  func resolvedTimeZone() -> TimeZone {
    timeZone
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : TimeZone(identifier: $0) } ?? .current
  }

  private func zonedCalendar() -> Calendar {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = resolvedTimeZone()
    return cal
  }

  private static func dayDiff(from atParts: DateComponents, to nowParts: DateComponents) -> Int? {
    let from = DateComponents(year: atParts.year, month: atParts.month, day: atParts.day)
    let to = DateComponents(year: nowParts.year, month: nowParts.month, day: nowParts.day)
    guard let fromDate = utcCalendar.date(from: from),
          let toDate = utcCalendar.date(from: to)
    else { return nil }
    return Int(round(toDate.timeIntervalSince(fromDate) / 86_400.0))
  }

  func asOfLabel(at now: Date) -> String {
    let cal = zonedCalendar()
    let atDate = Date(timeIntervalSince1970: updatedAt / 1000.0)
    let atParts = cal.dateComponents([.year, .month, .day, .hour, .minute], from: atDate)
    let nowParts = cal.dateComponents([.year, .month, .day], from: now)
    let tag = locale ?? LiveWidgetLocale.shared
    let words = StatusWidgetWords.forLocale(tag)
    guard let atYear = atParts.year,
          let atMonth = atParts.month,
          let atDay = atParts.day,
          let atHour = atParts.hour,
          let atMinute = atParts.minute,
          let nowYear = nowParts.year,
          let diff = Self.dayDiff(from: atParts, to: nowParts)
    else {
      return words.emptyHint
    }
    let clock = String(format: "%02d:%02d", atHour, atMinute)
    if diff == 0 {
      return asOf(clock, words: words)
    }
    if diff == 1 {
      if let template = labels?.asOfYesterdayTemplate, template.contains("{clock}") {
        return template.replacingOccurrences(of: "{clock}", with: clock)
      }
      return words.asOfYesterdayTemplate.replacingOccurrences(of: "{clock}", with: clock)
    }
    let month = words.month(atDate, number: atMonth, timeZone: cal.timeZone, locale: tag)
    let day = "\(atDay) \(month)"
    let date = atYear == nowYear ? day : "\(day) \(atYear)"
    return asOf(date, words: words)
  }

  private func asOf(_ label: String, words: StatusWidgetWords) -> String {
    if let template = labels?.asOfTemplate, template.contains("{when}") {
      return template.replacingOccurrences(of: "{when}", with: label)
    }
    return words.asOfTemplate.replacingOccurrences(of: "{when}", with: label)
  }

  private func nextBoundary(after date: Date, calendar cal: Calendar) -> Date? {
    let atDate = Date(timeIntervalSince1970: updatedAt / 1000.0)
    let atParts = cal.dateComponents([.year, .month, .day], from: atDate)
    let nowParts = cal.dateComponents([.year, .month, .day], from: date)
    guard let atYear = atParts.year,
          let nowYear = nowParts.year,
          let diff = Self.dayDiff(from: atParts, to: nowParts)
    else { return nil }
    if diff == 0 || diff == 1 {
      let startOfToday = cal.startOfDay(for: date)
      guard let nextDay = cal.date(byAdding: .day, value: 1, to: startOfToday) else { return nil }
      let startOfNext = cal.startOfDay(for: nextDay)
      return startOfNext > date ? startOfNext : cal.date(byAdding: .day, value: 1, to: startOfNext)
    }
    if diff < 0 {
      let target = atYear > nowYear
        ? cal.date(from: DateComponents(year: atYear, month: 1, day: 1))
        : cal.date(from: DateComponents(year: atYear, month: atParts.month, day: atParts.day))
      return target.flatMap { $0 > date ? $0 : nil }
    }
    if atYear == nowYear {
      return cal.date(from: DateComponents(year: nowYear + 1, month: 1, day: 1))
    }
    return nil
  }

  /// Future instants when `asOfLabel` changes (today -> yesterday -> date -> date with year),
  /// so WidgetKit rolls over locally without fetching anything.
  func rolloverDates(after now: Date) -> [Date] {
    let cal = zonedCalendar()
    var dates: [Date] = []
    var cursor = now
    for _ in 0..<3 {
      let before = asOfLabel(at: cursor)
      guard let next = nextBoundary(after: cursor, calendar: cal) else { break }
      if asOfLabel(at: next) != before {
        dates.append(next)
      }
      cursor = next
    }
    return dates
  }
}

private struct StatusWidgetWords {
  let emptyHint: String
  let sampleName: String
  let sampleStatus: String
  let asOfTemplate: String
  let asOfYesterdayTemplate: String
  let description: String
  let accessibilityHint: String
  let shortMonths: [String]?

  static let english = Self(
    emptyHint: "Tap to see status",
    sampleName: "Home",
    sampleStatus: "All good",
    asOfTemplate: "as of {when}",
    asOfYesterdayTemplate: "as of yesterday {clock}",
    description: "Shows your Whombat’s last status and opens the app.",
    accessibilityHint: "Opens Whombat",
    shortMonths: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  )

  static let byLanguage: [String: Self] = [
    "en": english,
    "nl": Self(
      emptyHint: "Tik om de status te zien",
      sampleName: "Thuis",
      sampleStatus: "Alles in orde",
      asOfTemplate: "van {when}",
      asOfYesterdayTemplate: "van gisteren {clock}",
      description: "Toont de laatste status van je Whombat en opent de app.",
      accessibilityHint: "Opent Whombat",
      shortMonths: nil
    ),
  ]

  static func forLocale(_ tag: String? = LiveWidgetLocale.shared) -> Self {
    byLanguage[LiveWidgetLocale.languageCode(tag)] ?? english
  }

  func month(_ date: Date, number: Int, timeZone: TimeZone, locale: String?) -> String {
    if let shortMonths {
      let index = number - 1
      return shortMonths.indices.contains(index) ? shortMonths[index] : ""
    }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: locale ?? "en-GB")
    formatter.timeZone = timeZone
    formatter.dateFormat = "MMM"
    return formatter.string(from: date).trimmingCharacters(in: CharacterSet(charactersIn: "."))
  }
}

struct WhombatStatusEntry: TimelineEntry {
  let date: Date
  let boxName: String
  let status: String
  let tone: String
  let asOf: String
  let isEmpty: Bool

  var accessibilityLabel: String {
    if isEmpty {
      return "\(boxName). \(status). \(asOf)."
    }
    return "\(boxName). \(status), \(asOf)."
  }

  static func empty(at date: Date) -> WhombatStatusEntry {
    WhombatStatusEntry(
      date: date,
      boxName: "Whombat",
      status: "Open Whombat",
      tone: "neutral",
      asOf: StatusWidgetWords.forLocale().emptyHint,
      isEmpty: true
    )
  }

  static func sample(at date: Date) -> WhombatStatusEntry {
    let words = StatusWidgetWords.forLocale()
    return WhombatStatusEntry(
      date: date,
      boxName: words.sampleName,
      status: words.sampleStatus,
      tone: "ok",
      asOf: words.asOfTemplate.replacingOccurrences(of: "{when}", with: "14:05"),
      isEmpty: false
    )
  }
}

struct WhombatStatusProvider: TimelineProvider {
  private static let appGroupInfoKey = "WhombatStatusWidgetAppGroup"
  private static let defaultAppGroup = "group.com.whombat.mobile"
  private static let defaultsKey = "com.whombat.live.widget.status"

  private static var groupDefaults: UserDefaults? {
    let group = (Bundle.main.object(forInfoDictionaryKey: appGroupInfoKey) as? String)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 } ?? defaultAppGroup
    return UserDefaults(suiteName: group)
  }

  private static func readSnapshot() -> StatusWidgetSnapshot? {
    guard let raw = groupDefaults?.string(forKey: defaultsKey),
          let data = raw.data(using: .utf8),
          let snapshot = try? JSONDecoder().decode(StatusWidgetSnapshot.self, from: data),
          !snapshot.boxName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          !snapshot.status.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          snapshot.updatedAt.isFinite,
          snapshot.updatedAt > 0
    else { return nil }
    return snapshot
  }

  func placeholder(in context: Context) -> WhombatStatusEntry {
    .sample(at: Date())
  }

  func getSnapshot(in context: Context, completion: @escaping (WhombatStatusEntry) -> Void) {
    let now = Date()
    if let snapshot = Self.readSnapshot() {
      completion(
        WhombatStatusEntry(
          date: now,
          boxName: snapshot.boxName,
          status: snapshot.status,
          tone: snapshot.tone,
          asOf: snapshot.asOfLabel(at: now),
          isEmpty: false
        )
      )
    } else if context.isPreview {
      completion(.sample(at: now))
    } else {
      completion(.empty(at: now))
    }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<WhombatStatusEntry>) -> Void) {
    let now = Date()
    guard let snapshot = Self.readSnapshot() else {
      completion(Timeline(entries: [.empty(at: now)], policy: .never))
      return
    }
    var entries = [
      WhombatStatusEntry(
        date: now,
        boxName: snapshot.boxName,
        status: snapshot.status,
        tone: snapshot.tone,
        asOf: snapshot.asOfLabel(at: now),
        isEmpty: false
      )
    ]
    for date in snapshot.rolloverDates(after: now) {
      entries.append(
        WhombatStatusEntry(
          date: date,
          boxName: snapshot.boxName,
          status: snapshot.status,
          tone: snapshot.tone,
          asOf: snapshot.asOfLabel(at: date),
          isEmpty: false
        )
      )
    }
    completion(Timeline(entries: entries, policy: .never))
  }
}

struct WhombatStatusWidget: Widget {
  let kind = "WhombatStatusWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: WhombatStatusProvider()) { entry in
      WhombatStatusWidgetView(entry: entry)
    }
    .configurationDisplayName("Whombat")
    .description(Text(StatusWidgetWords.forLocale().description))
    .supportedFamilies([.systemSmall])
  }
}

private struct WhombatStatusWidgetView: View {
  let entry: WhombatStatusEntry

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        WhombatMark(color: Palette.logo)
          .frame(width: 16, height: 13)
          .accessibilityHidden(true)
        Text(entry.boxName)
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(Palette.mut)
          .lineLimit(1)
      }
      Spacer(minLength: 8)
      HStack(alignment: .center, spacing: 7) {
        Circle()
          .fill(Palette.tone(entry.tone))
          .frame(width: 9, height: 9)
          .accessibilityHidden(true)
        Text(entry.status)
          .font(.system(size: 16, weight: .bold))
          .foregroundStyle(Palette.ink)
          .lineLimit(2)
          .minimumScaleFactor(0.85)
      }
      Text(entry.asOf)
        .font(.system(size: 12, weight: .regular, design: .monospaced))
        .foregroundStyle(Palette.mut)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.top, 4)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(entry.accessibilityLabel)
    .accessibilityHint(Text(StatusWidgetWords.forLocale().accessibilityHint))
    .widgetSurface(Palette.bg)
  }
}

private extension View {
  @ViewBuilder
  func widgetSurface(_ color: Color) -> some View {
    if #available(iOS 17.0, *) {
      self.containerBackground(color, for: .widget)
    } else {
      self
        .padding(16)
        .background(color)
    }
  }
}

/// The two small symbols from @whombat/brand, drawn in the widget's theme and tint.
struct WhombatMark: View {
  let color: Color
  var home = false

  var body: some View {
    ProductSymbol(home: home).fill(color, style: FillStyle(eoFill: true))
  }
}

private struct ProductSymbol: Shape {
  let home: Bool

  func path(in rect: CGRect) -> Path {
    var path = Path()
    func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
    if home {
      path.move(to: pt(16, 61))
      path.addQuadCurve(to: pt(25, 44), control: pt(16, 51))
      path.addLine(to: pt(67, 15))
      path.addQuadCurve(to: pt(93, 15), control: pt(80, 6))
      path.addLine(to: pt(105, 23.3))
      path.addLine(to: pt(105, 17))
      path.addQuadCurve(to: pt(110, 12), control: pt(105, 12))
      path.addLine(to: pt(119, 12))
      path.addQuadCurve(to: pt(124, 17), control: pt(124, 12))
      path.addLine(to: pt(124, 36.4))
      path.addLine(to: pt(135, 44))
      path.addQuadCurve(to: pt(144, 61), control: pt(144, 51))
      path.addLine(to: pt(144, 70))
      path.addCurve(to: pt(112, 101), control1: pt(144, 90), control2: pt(130, 101))
      path.addCurve(to: pt(80, 57), control1: pt(112, 76), control2: pt(101, 57))
      path.addCurve(to: pt(48, 101), control1: pt(59, 57), control2: pt(48, 76))
      path.addCurve(to: pt(16, 70), control1: pt(30, 101), control2: pt(16, 90))
      path.closeSubpath()
      path.addEllipse(in: CGRect(x: 70, y: 25, width: 20, height: 20))
    } else {
      path.move(to: pt(16, 66))
      path.addCurve(to: pt(30, 37), control1: pt(16, 54), control2: pt(22, 45))
      path.addCurve(to: pt(33, 12), control1: pt(25, 25), control2: pt(27, 15))
      path.addCurve(to: pt(55, 23), control1: pt(39, 9), control2: pt(50, 14))
      path.addCurve(to: pt(97, 19), control1: pt(69, 17), control2: pt(85, 16))
      path.addCurve(to: pt(118, 13), control1: pt(104, 11), control2: pt(113, 9))
      path.addCurve(to: pt(122, 29), control1: pt(122, 16), control2: pt(123, 23))
      path.addCurve(to: pt(144, 67), control1: pt(135, 39), control2: pt(144, 54))
      path.addCurve(to: pt(87, 101), control1: pt(144, 90), control2: pt(119, 98))
      path.addCurve(to: pt(16, 66), control1: pt(53, 104), control2: pt(16, 96))
      path.closeSubpath()
      path.addEllipse(in: CGRect(x: 51.75, y: 43.75, width: 14.5, height: 14.5))
      path.addEllipse(in: CGRect(x: 113.4, y: 35.4, width: 13.2, height: 13.2))
      path.move(to: pt(77, 67))
      path.addCurve(to: pt(97, 56), control1: pt(76, 60), control2: pt(83, 57))
      path.addCurve(to: pt(119, 64), control1: pt(112, 55), control2: pt(119, 57))
      path.addCurve(to: pt(101, 83), control1: pt(120, 76), control2: pt(112, 82))
      path.addCurve(to: pt(77, 67), control1: pt(87, 84), control2: pt(78, 77))
      path.closeSubpath()
    }
    let scale = min(rect.width / 128, rect.height / 92)
    return path.applying(CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
      tx: rect.midX - 80 * scale, ty: rect.midY - 56 * scale))
  }
}
