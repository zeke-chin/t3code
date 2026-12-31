import ActivityKit
import Foundation
import UIKit

/// Owned by the main-queue background session. The app and its extension share
/// only ActivityKit content, not an App Group or any Tailscale credentials.
public final class ConnectionActivity {
  private typealias Card = Activity<ConnectionAttributes>
  private static weak var current: ConnectionActivity?
  private static let modeKey = "t3.backgroundConnection.activityMode"
  private static let alertsKey = "t3.backgroundConnection.alerts"
  private static let titlesKey = "t3.backgroundConnection.activityTitles"
  private static let recentKey = "t3.backgroundConnection.activityRecent"

  private var mode = ConnectionAttributes.Mode(rawValue: UserDefaults.standard.string(forKey: modeKey) ?? "") ?? .status
  private var showTitles = UserDefaults.standard.object(forKey: titlesKey) as? Bool ?? true
  private var showRecent = UserDefaults.standard.object(forKey: recentKey) as? Bool ?? true
  private var alerts = Set(
    UserDefaults.standard.stringArray(forKey: alertsKey) ?? ConnectionAttributes.Event.allCases.map(\.rawValue)
  )
  private var pendingAlert: String?
  private var card: Card?
  private var content: ConnectionAttributes.ContentState?
  private var pending: Task<Void, Never>?
  private var confirming = false
  private var session: String?
  private var deadline: Date?
  private var snapshot: ConnectionAttributes.Snapshot?
  private var stop: (() -> Void)?
  private var failed = false

  init() {
    NotificationCenter.default.addObserver(
      self, selector: #selector(endOnTermination), name: UIApplication.willTerminateNotification, object: nil
    )
    // iOS can kill a suspended app without posting a termination notification.
    for old in Card.activities {
      Task { await old.end(nil, dismissalPolicy: .immediate) }
    }
  }

  @objc private func endOnTermination() {
    guard card != nil else { return }
    // UIKit can exit as soon as this callback returns. End off the main actor and bound the wait.
    let finished = DispatchSemaphore(value: 0)
    Task.detached(priority: .userInitiated) {
      for activity in Card.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      finished.signal()
    }
    _ = finished.wait(timeout: .now() + .milliseconds(250))
  }

  var settings: [String: Any] {
    var result: [String: Any] = [
      "activityMode": mode.rawValue,
      "activityTitles": showTitles,
      "activityRecent": showRecent,
      "activityAlerts": alerts.sorted(),
      "activityEnabled": ActivityAuthorizationInfo().areActivitiesEnabled,
      "activityFailed": failed,
    ]
    if let session { result["activitySession"] = session }
    return result
  }

  func start(stop: @escaping () -> Void) {
    self.stop = stop
    session = UUID().uuidString
    Self.current = self
  }

  func configure(mode choice: String, titles: Bool, recent: Bool) {
    guard let next = ConnectionAttributes.Mode(rawValue: choice) else { return }
    if next == .off {
      snapshot = nil
      dismiss()
    } else if showTitles && !titles {
      // Remove private content even if the app backgrounds before JS republishes.
      snapshot?.rows.removeAll()
      snapshot?.highlight = nil
      pendingAlert = nil
    }
    mode = next
    showTitles = titles
    showRecent = recent
    UserDefaults.standard.set(mode.rawValue, forKey: Self.modeKey)
    UserDefaults.standard.set(titles, forKey: Self.titlesKey)
    UserDefaults.standard.set(recent, forKey: Self.recentKey)
    failed = false
    render()
  }

  func setAlert(_ kind: String, enabled: Bool) {
    guard ConnectionAttributes.Event(rawValue: kind) != nil else { return }
    if enabled { alerts.insert(kind) } else { alerts.remove(kind) }
    UserDefaults.standard.set(alerts.sorted(), forKey: Self.alertsKey)
  }

  func refresh(remaining: TimeInterval?) {
    let next = remaining.map { Date().addingTimeInterval($0) }
    if abs((next?.timeIntervalSince1970 ?? 0) - (deadline?.timeIntervalSince1970 ?? 0)) > 0.5 {
      deadline = next
    }
    render()
  }

  func update(_ json: String, session id: String, titles: Bool, alert: Bool) throws -> Bool {
    guard id == session, mode != .off, titles == showTitles else { return false }
    let wasFailed = failed
    snapshot = try JSONDecoder().decode(ConnectionAttributes.Snapshot.self, from: Data(json.utf8))
    if alert, card != nil, !confirming, let row = snapshot?.highlight,
       let kind = row.event, alerts.contains(kind.rawValue) {
      pendingAlert = row.path
    }
    render()
    return failed != wasFailed
  }

  private func render() {
    guard let session, let snapshot, mode != .off else { return }
    guard ActivityAuthorizationInfo().areActivitiesEnabled else {
      dismiss()
      return
    }
    var state = ConnectionAttributes.ContentState(
      snapshot: snapshot, mode: mode, deadline: deadline, confirming: confirming
    )
    if !showRecent { state.snapshot.rows.removeAll { $0.event == .completed } }
    // Leave room for attributes and ActivityKit's envelope under its 4 KB limit.
    while (try? JSONEncoder().encode(state).count) ?? Int.max > 3600 {
      guard !state.snapshot.rows.isEmpty else { return }
      state.snapshot.rows.removeLast()
    }
    guard state != content || pendingAlert != nil else { return }
    let update = ActivityContent(state: state, staleDate: deadline)
    if let card {
      // Respect dismissal in the system UI for the rest of this session.
      guard card.activityState == .active || card.activityState == .stale else { return }
      content = state
      let previous = pending
      pending = Task { @MainActor [weak self] in
        await previous?.value
        guard let self, self.card?.id == card.id, self.content == state else { return }
        // Use the latest rows if another update arrived while this request was queued.
        let target = self.pendingAlert
        self.pendingAlert = nil
        var alert: AlertConfiguration?
        if let target, !state.confirming,
           let row = state.snapshot.highlight, row.path == target,
           let kind = row.event, self.alerts.contains(kind.rawValue), let label = row.attention {
          let body = self.showTitles ? row.title : label
          alert = AlertConfiguration(title: "T3 Code · \(label)", body: "\(body)", sound: .default)
        }
        await card.update(update, alertConfiguration: alert)
      }
    } else if UIApplication.shared.applicationState == .active {
      do {
        card = try Card.request(attributes: .init(session: session), content: update, pushType: nil)
        content = state
        failed = false
      } catch {
        failed = true
      }
    }
  }

  @MainActor
  public static func handle(_ action: String, session: String) async {
    guard let activity = current, session == activity.session, activity.card != nil else { return }
    switch action {
    case "ask": activity.confirming = true
    case "cancel": activity.confirming = false
    case "end" where activity.confirming: activity.stop?()
    default: return
    }
    activity.render()
    await activity.pending?.value
  }

  private func dismiss() {
    pendingAlert = nil
    confirming = false
    content = nil
    guard let old = card else { return }
    card = nil
    let previous = pending
    // Stopping location removes the background execution time needed to end the card.
    let app = UIApplication.shared
    let task = app.beginBackgroundTask(withName: "End connection activity")
    pending = Task { @MainActor in
      defer { if task != .invalid { app.endBackgroundTask(task) } }
      await previous?.value
      await old.end(nil, dismissalPolicy: .immediate)
    }
  }

  func finish() {
    if Self.current === self { Self.current = nil }
    session = nil
    snapshot = nil
    deadline = nil
    stop = nil
    failed = false
    dismiss()
  }
}
