import CoreLocation
import ExpoModulesCore
import Foundation
import UIKit

public final class T3BackgroundConnectionModule: Module {
  // Core Location terminates the process if background updates are enabled without the capability.
  private let available = (Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String])?.contains("location") == true
    && Bundle.main.object(forInfoDictionaryKey: "NSLocationWhenInUseUsageDescription") != nil

  private lazy var session = BackgroundConnection { [weak self] in
    self?.sendEvent("backgroundConnectionStatus", $0)
  }

  public func definition() -> ModuleDefinition {
    Name("T3BackgroundConnection")
    // Expo routes native events by name across modules, including the tailnet status stream.
    Events("backgroundConnectionStatus")
    Constant("available") { self.available }

    AsyncFunction("setHasEnvironments") { (available: Bool) in
      if self.available { self.session.setHasEnvironments(available) }
    }.runOnQueue(.main)

    AsyncFunction("start") {
      if self.available { self.session.start() }
    }.runOnQueue(.main)

    AsyncFunction("stop") {
      if self.available { self.session.stop() }
    }.runOnQueue(.main)

    AsyncFunction("setDuration") { (minutes: Int) in
      if self.available { self.session.setDuration(minutes) }
    }.runOnQueue(.main)

    AsyncFunction("configureActivity") { (mode: String, titles: Bool, recent: Bool) in
      guard self.available else { return }
      self.session.activity.configure(mode: mode, titles: titles, recent: recent)
      self.session.report()
    }.runOnQueue(.main)

    AsyncFunction("setActivityAlert") { (kind: String, enabled: Bool) in
      guard self.available else { return }
      self.session.activity.setAlert(kind, enabled: enabled)
      self.session.report()
    }.runOnQueue(.main)

    AsyncFunction("updateActivity") { (json: String, session: String, titles: Bool, alert: Bool) in
      guard self.available else { return }
      if try self.session.activity.update(json, session: session, titles: titles, alert: alert) {
        self.session.report()
      }
    }.runOnQueue(.main)

    OnAppBecomesActive {
      if self.available { self.session.refresh() }
    }
    OnAppEntersBackground {
      if self.available && self.session.state == .requesting { self.session.finish(.interrupted) }
    }
    OnDestroy {
      if self.available {
        DispatchQueue.main.async { self.session.invalidate() }
      }
    }
  }
}

/// Owns one user-initiated session on the main run loop, independent of the selected network route.
private final class BackgroundConnection: NSObject, CLLocationManagerDelegate {
  enum State: String {
    case off, requesting, active, denied, restricted, failed, expired, interrupted
  }

  private static let enabledKey = "t3.backgroundConnection.enabled"
  private static let durationKey = "t3.backgroundConnection.minutes"
  private static let runningKey = "t3.backgroundConnection.running"
  private static let choices = [15, 30, 60, 180, 0]

  private(set) var state: State
  let activity = ConnectionActivity()
  private var hasEnvironments = false
  private var pendingStart: Bool
  private var minutes: Int
  private var manager: CLLocationManager?
  private var started: ContinuousClock.Instant?
  private var expiry: DispatchSourceTimer?
  private let publish: ([String: Any]) -> Void

  init(publish: @escaping ([String: Any]) -> Void) {
    self.publish = publish
    let defaults = UserDefaults.standard
    pendingStart = defaults.object(forKey: Self.enabledKey) as? Bool ?? true
    let saved = defaults.object(forKey: Self.durationKey) as? Int ?? 60
    minutes = Self.choices.contains(saved) ? saved : 60
    state = defaults.bool(forKey: Self.runningKey) ? .interrupted : .off
    defaults.removeObject(forKey: Self.runningKey)
    super.init()
  }

  private var deadline: ContinuousClock.Instant? {
    guard minutes != 0, let started else { return nil }
    return started.advanced(by: .seconds(minutes * 60))
  }

  private var remainingSeconds: TimeInterval? {
    guard let deadline else { return nil }
    let remaining = ContinuousClock.now.duration(to: deadline).components
    return Double(remaining.seconds) + Double(remaining.attoseconds) / 1e18
  }

  func report() {
    if state == .active { activity.refresh(remaining: remainingSeconds) }
    var status = activity.settings
    status["state"] = state.rawValue
    status["minutes"] = minutes
    if let remainingSeconds {
      status["expiresAtMs"] = (Date().timeIntervalSince1970 + remainingSeconds) * 1000
    }
    publish(status)
  }

  func setDuration(_ value: Int) {
    guard Self.choices.contains(value) else { return }
    minutes = value
    UserDefaults.standard.set(value, forKey: Self.durationKey)
    scheduleExpiry()
  }

  private func scheduleExpiry() {
    expiry?.cancel()
    expiry = nil
    if let remainingSeconds {
      guard remainingSeconds > 0 else { return finish(.expired) }
      // iOS can coalesce a long background sleep well past the user's chosen stop time.
      let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
      timer.schedule(wallDeadline: .now() + remainingSeconds, leeway: .nanoseconds(0))
      timer.setEventHandler { [weak self] in
        guard let self, let deadline = self.deadline else { return }
        if deadline <= .now { self.finish(.expired) }
        else { self.scheduleExpiry() }
      }
      expiry = timer
      timer.activate()
    }
    report()
  }

  func setHasEnvironments(_ available: Bool) {
    let lostLast = hasEnvironments && !available
    hasEnvironments = available
    if lostLast, manager != nil {
      pendingStart = true
      return finish(.off)
    }
    refresh()
  }

  func start() {
    UserDefaults.standard.set(true, forKey: Self.enabledKey)
    begin()
  }

  func stop() {
    UserDefaults.standard.set(false, forKey: Self.enabledKey)
    pendingStart = false
    finish(.off)
  }

  private func begin() {
    // Consume the launch request once. Returning to the app must not renew an expired timer.
    pendingStart = false
    guard manager == nil else { return report() }
    guard UIApplication.shared.applicationState == .active else { return finish(.interrupted) }
    let manager = CLLocationManager()
    self.manager = manager
    state = .requesting
    manager.delegate = self
    if manager.authorizationStatus == .notDetermined {
      report()
      manager.requestWhenInUseAuthorization()
    } else {
      refresh()
    }
  }

  func refresh() {
    if pendingStart, hasEnvironments, UIApplication.shared.applicationState == .active {
      return begin()
    }
    if let deadline, deadline <= .now { return finish(.expired) }
    guard let manager else {
      if state == .denied || state == .restricted || state == .interrupted {
        switch CLLocationManager().authorizationStatus {
        case .denied: state = .denied
        case .restricted: state = .restricted
        case .authorizedWhenInUse, .authorizedAlways:
          if state == .denied || state == .restricted {
            pendingStart = true
            if hasEnvironments, UIApplication.shared.applicationState == .active { return begin() }
            state = .off
          }
        default: if state != .interrupted { state = .off }
        }
      }
      return report()
    }
    switch manager.authorizationStatus {
    case .notDetermined:
      if state == .active { finish(.denied) }
    case .denied: finish(.denied)
    case .restricted: finish(.restricted)
    case .authorizedAlways, .authorizedWhenInUse:
      // The permission callback can precede didBecomeActive when the system prompt closes.
      guard state == .requesting, UIApplication.shared.applicationState == .active else {
        return report()
      }
      manager.desiredAccuracy = kCLLocationAccuracyThreeKilometers
      manager.pausesLocationUpdatesAutomatically = false
      manager.showsBackgroundLocationIndicator = true
      manager.allowsBackgroundLocationUpdates = true
      state = .active
      started = .now
      UserDefaults.standard.set(true, forKey: Self.runningKey)
      activity.start { [weak self] in self?.stop() }
      manager.startUpdatingLocation()
      scheduleExpiry()
    @unknown default: finish(.failed)
    }
  }

  func invalidate() {
    activity.finish()
    expiry?.cancel()
    expiry = nil
    started = nil
    manager?.delegate = nil
    manager?.stopUpdatingLocation()
    manager?.allowsBackgroundLocationUpdates = false
    manager = nil
  }

  func finish(_ result: State) {
    invalidate()
    UserDefaults.standard.removeObject(forKey: Self.runningKey)
    state = result
    report()
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    if self.manager === manager { refresh() }
  }

  // No coordinates cross the module boundary or enter storage, logs, or diagnostics.
  func locationManager(_: CLLocationManager, didUpdateLocations _: [CLLocation]) {}

  func locationManagerDidPauseLocationUpdates(_ manager: CLLocationManager) {
    if self.manager === manager { finish(.interrupted) }
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    guard self.manager === manager else { return }
    switch (error as? CLError)?.code {
    case .locationUnknown, .network: return
    case .denied: finish(manager.authorizationStatus == .restricted ? .restricted : .denied)
    default: finish(.failed)
    }
  }
}
