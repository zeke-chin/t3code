import ActivityKit
import SwiftUI
import WidgetKit

private typealias Context = ActivityViewContext<ConnectionAttributes>
private let threadsURL = URL(string: "t3code-tailnet://background-activity")!

@main
struct ConnectionWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: ConnectionAttributes.self) { context in
      VStack(spacing: 10) {
        HStack(spacing: 10) {
          Mark()
          Status(context: context)
          Spacer(minLength: 0)
          Host(context: context)
        }
        // The Lock Screen only exposes the summary. Thread titles stay on the expanded island.
        if context.state.confirming && !context.isStale {
          Confirmation(context: context)
        } else {
          if let row = context.highlight, let label = row.attention {
            HStack(spacing: 5) {
              Image(systemName: row.symbol)
              Text(verbatim: label)
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(row.color)
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          Footer(context: context)
        }
      }
      .padding()
      .activityBackgroundTint(.black)
      .activitySystemActionForegroundColor(.white)
      .foregroundStyle(.white)
      .widgetURL(context.highlight?.url ?? threadsURL)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 7) {
            Mark()
            Status(context: context)
          }.padding(.leading, 6)
        }
        DynamicIslandExpandedRegion(.trailing) {
          Host(context: context).padding(.trailing, 6)
        }
        DynamicIslandExpandedRegion(.bottom) {
          Group {
            if context.state.confirming && !context.isStale {
              Confirmation(context: context)
            } else {
              VStack(spacing: 2) {
                Rows(context: context)
                Divider().overlay(.white.opacity(0.15))
                Footer(context: context).fixedSize(horizontal: false, vertical: true)
              }
            }
          }
          .padding(.horizontal, 6)
        }
      } compactLeading: {
        Mark()
      } compactTrailing: {
        Status(context: context, compact: true)
      } minimal: {
        Mark(width: 23).overlay(alignment: .bottomTrailing) {
          Circle().fill(context.tint).frame(width: 6, height: 6).offset(x: 3, y: 1)
        }
      }
      .widgetURL(context.highlight?.url)
      .keylineTint(context.highlight?.color ?? context.tint)
    }
  }
}

private extension ActivityViewContext where Attributes == ConnectionAttributes {
  var highlight: ConnectionAttributes.Row? {
    guard !isStale, !state.confirming else { return nil }
    return state.snapshot.highlight
  }

  var tint: Color {
    if isStale { return .gray }
    switch state.snapshot.phase {
    case "connected": return Color(red: 0.40, green: 0.90, blue: 0.70)
    case "offline": return .red
    default: return .orange
    }
  }
}

private extension ConnectionAttributes.Row {
  var url: URL? {
    guard path.hasPrefix("/threads/") else { return nil }
    return URL(string: "t3code-tailnet://" + path.dropFirst())
  }

  var color: Color {
    switch event {
    case .completed: return .mint
    case .failed: return .red
    case .approval, .input, nil: return .orange
    }
  }

  var symbol: String {
    switch event {
    case .completed: return "checkmark.circle.fill"
    case .failed: return "exclamationmark.circle.fill"
    case .approval: return "hand.raised.fill"
    case .input, nil: return "bubble.left.fill"
    }
  }
}

private struct Mark: View {
  var width: CGFloat = 30
  var body: some View {
    Image("T3Mark").resizable().renderingMode(.template).scaledToFit()
      .frame(width: width, height: width * 0.67)
      .foregroundStyle(.white)
      .accessibilityLabel("T3 Code")
  }
}

private struct Host: View {
  let context: Context
  var body: some View {
    Label(context.state.snapshot.host, systemImage: "laptopcomputer")
      .font(.system(size: 13, weight: .medium))
      .lineLimit(1).minimumScaleFactor(0.82).truncationMode(.middle).privacySensitive()
  }
}

private struct Countdown: View {
  let deadline: Date
  var body: some View {
    let now = Date()
    Text(timerInterval: now...max(now, deadline), countsDown: true)
      .monospacedDigit().lineLimit(1).minimumScaleFactor(0.78)
      .frame(width: deadline.timeIntervalSince(now) >= 3600 ? 53 : 43)
  }
}

private struct CompactCounts: View {
  let snapshot: ConnectionAttributes.Snapshot

  var body: some View {
    let waiting = snapshot.waitingCount ?? 0
    let working = max(0, snapshot.count - waiting)
    let both = working > 0 && waiting > 0
    HStack(spacing: 4) {
      if working > 0 || waiting == 0 {
        metric("progress.indicator", working, snapshot.labels.working)
      }
      if waiting > 0 {
        metric("hand.raised.fill", waiting, snapshot.labels.waiting)
          .foregroundStyle(Color(red: 1, green: 0.77, blue: 0.41))
      }
    }
    .font(.system(size: both && max(working, waiting) >= 10 ? 10 : 12, weight: .semibold))
    .monospacedDigit()
    .lineLimit(1)
    .minimumScaleFactor(0.75)
  }

  private func metric(_ icon: String, _ value: Int, _ label: String?) -> some View {
    HStack(spacing: 2) {
      Image(systemName: icon)
      Text(verbatim: value > 99 ? "99+" : String(value))
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: label.map { "\($0) \(value)" } ?? snapshot.summary))
  }
}

private struct Status: View {
  let context: Context
  var compact = false
  var body: some View {
    let state = context.state
    let snapshot = state.snapshot
    let showMetric = compact && snapshot.phase == "connected" && !context.isStale
    HStack(spacing: 4) {
      if showMetric && state.mode == .count {
        CompactCounts(snapshot: snapshot)
      } else if showMetric && state.mode == .timer, let deadline = state.deadline {
        Countdown(deadline: deadline)
      } else {
        if !context.isStale && ["connecting", "reconnecting"].contains(snapshot.phase) {
          Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 10, weight: .semibold))
        } else {
          Circle().frame(width: 6, height: 6)
        }
        Text(verbatim: context.isStale ? snapshot.labels.stale : snapshot.status)
          .lineLimit(1).minimumScaleFactor(0.65)
      }
    }
    .font(.system(size: compact ? 12 : 13, weight: .semibold))
    .foregroundStyle(context.tint)
    .accessibilityElement(children: .combine)
  }
}

private struct Rows: View {
  let context: Context
  var body: some View {
    let snapshot = context.state.snapshot
    VStack(spacing: 0) {
      if context.isStale || snapshot.rows.isEmpty {
        Text(verbatim: context.isStale ? snapshot.labels.stale : (snapshot.count > 0 ? snapshot.summary : snapshot.message))
          .font(.subheadline).foregroundStyle(.secondary)
          .lineLimit(2).multilineTextAlignment(.center).frame(minHeight: 42)
      } else {
        // The header and system insets leave about 101 pt for three rows, the divider and the 29 pt footer.
        let rowHeight: CGFloat = snapshot.rows.count >= 3 ? 22 : 25
        ForEach(snapshot.rows, id: \.path) { row in
          if let destination = row.url {
            Link(destination: destination) {
              SessionRow(row: row, live: snapshot.phase == "connected" || snapshot.phase == "partial")
                .frame(minHeight: 20, idealHeight: rowHeight, maxHeight: rowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
          }
        }
      }
    }
  }
}

private struct SessionRow: View {
  let row: ConnectionAttributes.Row
  let live: Bool

  var body: some View {
    let pending = live && row.attention != nil
    HStack(spacing: 7) {
      ZStack {
        RoundedRectangle(cornerRadius: 5).fill((pending ? row.color : .blue).gradient)
        if row.project.lowercased() == "t3code" {
          Mark(width: 17)
        } else {
          Text(verbatim: String(row.project.prefix(1)).uppercased())
            .font(.system(size: 11, weight: .bold))
        }
      }.frame(width: 18, height: 18).accessibilityHidden(true)
      HStack(spacing: 6) {
        Text(verbatim: row.title)
          .font(.system(size: 14, weight: .medium))
          .lineLimit(1).truncationMode(.tail)
          .frame(minWidth: 40, alignment: .leading)
        if row.title != row.project {
          Text(verbatim: row.project)
            .font(.system(size: 12)).foregroundStyle(.secondary)
            .lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
        }
      }
      .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
      if live, let attention = row.attention {
        HStack(spacing: 3) {
          if row.event != nil { Image(systemName: row.symbol) }
          Text(verbatim: attention)
        }
        .font(.caption.weight(.semibold)).foregroundStyle(row.color)
        .minimumScaleFactor(0.78).frame(maxWidth: 94, alignment: .trailing)
      } else if live, let start = row.startedAt {
        // WidgetKit's updating date text can accept the full proposed row width.
        Text(Date(timeIntervalSince1970: start), style: .timer)
          .font(.system(size: 12)).monospacedDigit().foregroundStyle(.secondary)
          .multilineTextAlignment(.trailing).minimumScaleFactor(0.75)
          .frame(width: 58, alignment: .trailing)
      }
    }
    .foregroundStyle(live ? Color.white : .gray).lineLimit(1)
    .frame(maxWidth: .infinity, alignment: .leading)
    .privacySensitive()
  }
}

private struct Footer: View {
  let context: Context
  var body: some View {
    let snapshot = context.state.snapshot
    HStack(spacing: 7) {
      if !snapshot.route.isEmpty {
        Text(verbatim: snapshot.route).foregroundStyle(.secondary)
      }
      if !context.isStale && (snapshot.count > 0 || snapshot.rows.contains { $0.event == .completed }) {
        Link(destination: threadsURL) {
          HStack(spacing: 4) {
            Text(verbatim: snapshot.summary)
            if snapshot.phase != "connected" && snapshot.phase != "partial" {
              Text(verbatim: String(snapshot.count))
            }
          }
          .foregroundStyle(Color(red: 0.57, green: 0.78, blue: 1))
        }.buttonStyle(.plain).layoutPriority(1)
      }
      if let deadline = context.state.deadline, !context.isStale {
        HStack(spacing: 1) {
          Image(systemName: "timer")
          Countdown(deadline: deadline)
        }.foregroundStyle(.secondary).layoutPriority(1)
      }
      Spacer(minLength: 0)
      if !context.isStale {
        Button(intent: ConnectionActivityIntent(session: context.attributes.session, action: "ask")) {
          HStack(spacing: 5) {
            Image(systemName: "stop.fill").font(.system(size: 9)).foregroundStyle(.red)
            Text(verbatim: snapshot.labels.stop)
          }
          .padding(.horizontal, 11).frame(minHeight: 29)
          .background(.white.opacity(0.15), in: Capsule())
        }.buttonStyle(.plain).layoutPriority(2)
      }
    }
    .font(.system(size: 12, weight: .medium)).lineLimit(1).minimumScaleFactor(0.78)
  }
}

private struct Confirmation: View {
  let context: Context
  var body: some View {
    let labels = context.state.snapshot.labels
    VStack(spacing: 6) {
      Text(verbatim: labels.confirm).font(.subheadline.bold())
      Text(verbatim: labels.continued).font(.caption).foregroundStyle(.secondary)
      HStack(spacing: 12) {
        Button(intent: ConnectionActivityIntent(session: context.attributes.session, action: "cancel")) {
          Text(verbatim: labels.cancel).frame(maxWidth: .infinity, minHeight: 34)
            .background(.white.opacity(0.16), in: Capsule())
        }
        Button(intent: ConnectionActivityIntent(session: context.attributes.session, action: "end")) {
          Text(verbatim: labels.stop).frame(maxWidth: .infinity, minHeight: 34)
            .foregroundStyle(.red).background(.red.opacity(0.18), in: Capsule())
        }
      }
      .font(.subheadline.weight(.medium)).buttonStyle(.plain)
    }
    .multilineTextAlignment(.center).padding(.vertical, 4)
  }
}
