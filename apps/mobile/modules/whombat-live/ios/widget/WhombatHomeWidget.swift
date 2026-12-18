import SwiftUI
import WidgetKit

/// The Whombat Home widget's snapshot, written by the app into the shared App Group
/// (`apps/mobile/src/live/homeWidget.ts`): the Home box's name, the person's favourites with their states and the
/// words to show, all in the app's language. The widget draws it as it is and never reads anything itself.
struct HomeWidgetData: Decodable {
  struct Tile: Decodable {
    let name: String
    let place: String?
    let state: String
    let on: Bool
    let hint: String
    let url: String

    /// Only the app's own `whombat://homebox/…` links: nothing in a snapshot opens anything else.
    var link: URL? {
      guard url.hasPrefix("whombat://homebox/") else { return nil }
      return URL(string: url)
    }
  }

  let v: Int
  let box: String
  let boxName: String
  let open: String
  let empty: String
  let tiles: [Tile]
  let lightsOff: Tile
  /// When the snapshot was saved (epoch ms, the phone's clock); backward clock jumps fail closed for shared views.
  var updatedAt: Double? = nil
  /// When a shared view runs out (epoch ms, the phone's clock); favourites have none. From then on no tiles show,
  /// whether or not the app runs to write the widget again.
  var expiresAt: Double? = nil

  /// What shows at `date`: the snapshot as written, or without its tiles once its shared view ran out or clock jumped back.
  func shown(at date: Date) -> HomeWidgetData {
    let nowMs = date.timeIntervalSince1970 * 1000
    let backward = updatedAt.map { $0 > 0 && nowMs < $0 } ?? false
    guard let ms = expiresAt, nowMs >= ms || backward else { return self }
    return HomeWidgetData(v: v, box: box, boxName: boxName, open: open, empty: empty, tiles: [], lightsOff: lightsOff)
  }
}

private struct HomeWidgetWords {
  let noSnapshot: String
  let description: String
  let sampleBox: String
  let sampleLightsOff: String
  let sampleLamp: String
  let sampleLampState: String
  let sampleScene: String
  let sampleSceneState: String

  static let english = Self(
    noSnapshot: "Open Whombat Home in the app to show your favourites here.",
    description: "Your favourites in Whombat Home and All lights off, one tap each.",
    sampleBox: "Home",
    sampleLightsOff: "All lights off",
    sampleLamp: "Kitchen lamp",
    sampleLampState: "On · Kitchen",
    sampleScene: "Evening",
    sampleSceneState: "Scene"
  )

  static let byLanguage: [String: Self] = [
    "en": english,
    "nl": Self(
      noSnapshot: "Open Whombat Home in de app om hier je favorieten te zien.",
      description: "Je favorieten in Whombat Home en Alle lampen uit, met één tik.",
      sampleBox: "Thuis",
      sampleLightsOff: "Alle lampen uit",
      sampleLamp: "Keukenlamp",
      sampleLampState: "Aan · Keuken",
      sampleScene: "Avond",
      sampleSceneState: "Scène"
    ),
  ]

  static func forLocale(_ tag: String? = LiveWidgetLocale.shared) -> Self {
    byLanguage[LiveWidgetLocale.languageCode(tag)] ?? english
  }
}

struct WhombatHomeEntry: TimelineEntry {
  let date: Date
  let data: HomeWidgetData?

  static func sample(at date: Date) -> WhombatHomeEntry {
    let w = HomeWidgetWords.forLocale()
    let off = HomeWidgetData.Tile(name: w.sampleLightsOff, place: nil, state: "", on: false, hint: "", url: "")
    return WhombatHomeEntry(
      date: date,
      data: HomeWidgetData(
        v: 1,
        box: "",
        boxName: w.sampleBox,
        open: "",
        empty: "",
        tiles: [
          HomeWidgetData.Tile(name: w.sampleLamp, place: nil, state: w.sampleLampState, on: true, hint: "", url: ""),
          HomeWidgetData.Tile(name: w.sampleScene, place: nil, state: w.sampleSceneState, on: false, hint: "", url: ""),
        ],
        lightsOff: off
      )
    )
  }
}

struct WhombatHomeProvider: TimelineProvider {
  private static let appGroupInfoKey = "WhombatStatusWidgetAppGroup"
  private static let defaultAppGroup = "group.com.whombat.mobile"
  private static let defaultsKey = "com.whombat.live.widget.home"

  private static func read() -> HomeWidgetData? {
    let group = (Bundle.main.object(forInfoDictionaryKey: appGroupInfoKey) as? String)
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .flatMap { $0.isEmpty ? nil : $0 } ?? defaultAppGroup
    guard let raw = UserDefaults(suiteName: group)?.string(forKey: defaultsKey),
          let bytes = raw.data(using: .utf8),
          let data = try? JSONDecoder().decode(HomeWidgetData.self, from: bytes),
          data.v == 1,
          !data.boxName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return nil }
    return data
  }

  func placeholder(in context: Context) -> WhombatHomeEntry {
    .sample(at: Date())
  }

  func getSnapshot(in context: Context, completion: @escaping (WhombatHomeEntry) -> Void) {
    if let data = Self.read() {
      let now = Date()
      completion(WhombatHomeEntry(date: now, data: data.shown(at: now)))
    } else if context.isPreview {
      completion(.sample(at: Date()))
    } else {
      completion(WhombatHomeEntry(date: Date(), data: nil))
    }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<WhombatHomeEntry>) -> Void) {
    // The app redraws the widget whenever it writes a new snapshot. The one thing that changes on its own is a shared
    // view running out: a second entry at that moment shows it without its tiles.
    let now = Date()
    let data = Self.read()
    var entries = [WhombatHomeEntry(date: now, data: data?.shown(at: now))]
    if let data, let ms = data.expiresAt, !data.tiles.isEmpty {
      let end = Date(timeIntervalSince1970: ms / 1000)
      if end > now { entries.append(WhombatHomeEntry(date: end, data: data.shown(at: end))) }
    }
    completion(Timeline(entries: entries, policy: .never))
  }
}

/// The person's favourites on one Whombat Home box (four on a medium widget, eight on a large one) and All lights off.
/// A tap opens the app with its tile's link; the app does what the tile says in the person's own sealed session,
/// which only the app holds, so no App Intent runs here.
struct WhombatHomeWidget: Widget {
  let kind = "WhombatHomeWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: WhombatHomeProvider()) { entry in
      WhombatHomeWidgetView(entry: entry)
    }
    .configurationDisplayName("Whombat Home")
    .description(Text(HomeWidgetWords.forLocale().description))
    .supportedFamilies([.systemMedium, .systemLarge])
  }
}

private struct WhombatHomeWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: WhombatHomeEntry

  private var limit: Int { family == .systemLarge ? 8 : 4 }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      header
      if let data = entry.data {
        let tiles = Array(data.tiles.prefix(limit))
        if tiles.isEmpty {
          message(data.empty)
        } else {
          grid(tiles)
        }
      } else {
        message(HomeWidgetWords.forLocale().noSnapshot)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: (entry.data?.open).flatMap { $0.isEmpty ? nil : $0 } ?? "whombat://"))
    .homeWidgetSurface(Palette.bg)
  }

  private var header: some View {
    HStack(spacing: 6) {
      WhombatMark(color: Palette.logo, home: true)
        .frame(width: 16, height: 13)
        .accessibilityHidden(true)
      Text(entry.data?.boxName ?? "Whombat Home")
        .font(.system(size: 13, weight: .medium))
        .foregroundStyle(Palette.mut)
        .lineLimit(1)
      Spacer(minLength: 8)
      if let off = entry.data?.lightsOff {
        tap(off) {
          Text(off.name)
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(Palette.btnfg)
            .lineLimit(1)
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .background(Capsule().fill(Palette.btn))
            .frame(minHeight: 44)
        }
        .accessibilityLabel(off.name)
        .accessibilityHint(off.hint)
      }
    }
    .frame(minHeight: 44)
  }

  private func message(_ text: String) -> some View {
    Text(text)
      .font(.system(size: 13))
      .foregroundStyle(Palette.mut)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  private func grid(_ tiles: [HomeWidgetData.Tile]) -> some View {
    let rows = stride(from: 0, to: tiles.count, by: 2).map { Array(tiles[$0..<min($0 + 2, tiles.count)]) }
    return VStack(spacing: 6) {
      ForEach(rows.indices, id: \.self) { r in
        HStack(spacing: 6) {
          ForEach(rows[r].indices, id: \.self) { i in
            tile(rows[r][i])
          }
          if rows[r].count == 1 {
            Color.clear.frame(maxWidth: .infinity)
          }
        }
      }
    }
  }

  private func tile(_ t: HomeWidgetData.Tile) -> some View {
    let detail = [t.state, t.place ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    return tap(t) {
      VStack(alignment: .leading, spacing: 1) {
        Text(t.name)
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(t.on ? Palette.btnfg : Palette.ink)
          .lineLimit(1)
        Text(detail)
          .font(.system(size: 12))
          .foregroundStyle(t.on ? Palette.btnfg : Palette.mut)
          .lineLimit(1)
      }
      .padding(.horizontal, 10)
      .frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity, alignment: .leading)
      .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(t.on ? Palette.btn : Palette.sf)
      )
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([t.name, t.place ?? "", t.state].filter { !$0.isEmpty }.joined(separator: ", "))
    .accessibilityHint(t.hint)
  }

  @ViewBuilder
  private func tap<Content: View>(_ t: HomeWidgetData.Tile, @ViewBuilder content: () -> Content) -> some View {
    if let link = t.link {
      Link(destination: link) { content() }
    } else {
      content()
    }
  }
}

private extension View {
  @ViewBuilder
  func homeWidgetSurface(_ color: Color) -> some View {
    if #available(iOS 17.0, *) {
      self.containerBackground(color, for: .widget)
    } else {
      self
        .padding(12)
        .background(color)
    }
  }
}
