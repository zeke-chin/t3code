import CTailscale
import Foundation
import Network
#if os(iOS)
import UIKit
#endif

final class TailnetNode {
  static let shared = TailnetNode()

  struct Route: Hashable {
    let target: String
    let localPort: UInt16

    var localUrl: String { "http://127.0.0.1:\(localPort)" }

    var isValid: Bool {
      guard (43773...49151).contains(localPort) else { return false }
      let secure = target.hasPrefix("https://")
      let address = secure ? target.dropFirst(8) : target[...]
      let parts = address.split(separator: ":", omittingEmptySubsequences: false)
      guard parts.count == 2, let port = UInt16(parts[1]), port > 0, String(port) == parts[1] else { return false }
      if secure {
        return parts[0].wholeMatch(of: #/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net/#) != nil
      }
      guard let ip = IPv4Address(String(parts[0])) else { return false }
      return ip.rawValue.map(String.init).joined(separator: ".") == parts[0]
        && ip.rawValue[0] == 100 && (64...127).contains(ip.rawValue[1])
    }
  }

  struct Config: Equatable {
    let hostname: String
    let routes: [Route]

    var isValid: Bool {
      hostname.wholeMatch(of: #/[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?/#) != nil
        && routes.allSatisfy(\.isValid)
        && Set(routes.map(\.target)).count == routes.count
        && Set(routes.map(\.localPort)).count == routes.count
    }
  }

  struct RouteStatus: Equatable {
    let route: Route
    var ready = false
    var error: String?

    var event: [String: Any] {
      var result: [String: Any] = ["target": route.target, "localPort": Int(route.localPort)]
      if ready { result["localUrl"] = route.localUrl }
      if let error { result["routeError"] = error }
      return result
    }
  }

  enum Status: Equatable {
    case off, starting, needsApproval, needsKey
    case running(String, [RouteStatus])
    case error(String)

    var isRunning: Bool {
      if case .running = self { return true }
      return false
    }

    var event: [String: Any] {
      switch self {
      case .off: return ["state": "off"]
      case .starting: return ["state": "starting"]
      case .needsApproval: return ["state": "needsApproval"]
      case .needsKey: return ["state": "needsKey"]
      case let .running(ip, routes):
        return ["state": "running", "ip": ip, "routes": routes.map(\.event)]
      case let .error(message): return ["state": "error", "message": message]
      }
    }
  }

  private let queue = DispatchQueue(label: "com.t3tools.tailnet.lifecycle")
  private let lock = NSLock()
  private var status = Status.off
  private var handle: Int32?
  private var configuration: Config?
  private var pathMonitor: NWPathMonitor?
  private var wakeOnReady = Set<Route>()
  private var forwarders: [Route: TailnetForwarder] = [:]
  private let directory = URL.applicationSupportDirectory.appending(path: "t3-tailnet", directoryHint: .isDirectory)
  private var observer: ((Status, String?) -> Void)?

  func observe(_ observer: @escaping (Status, String?) -> Void) {
    lock.withLock { self.observer = observer }
  }

  private init() {
    setenv("TS_NO_LOGS_NO_SUPPORT", "true", 1)
  }

  func getStatus() -> Status { lock.withLock { status } }

  private func publish(_ value: Status, readyOrigin: String? = nil) {
    let notify = lock.withLock { () -> ((Status, String?) -> Void)? in
      guard readyOrigin != nil || value != status else { return nil }
      status = value
      return observer
    }
    notify?(value, readyOrigin)
  }

  func start(_ config: Config, authKey: String?, done: @escaping () -> Void) {
    queue.async { [self] in
      defer { done() }
      guard config.isValid else { return publish(.error("config")) }
      if authKey == nil, config.hostname == configuration?.hostname, let handle {
        configuration = config
        switch getStatus() {
        case let .running(ip, routes):
          reconcile(handle, config: config, ip: ip, previous: routes)
          return
        case .starting, .needsApproval:
          return
        default: break
        }
      }
      boot(config, authKey: authKey)
    }
  }

  private func boot(_ config: Config, authKey: String?) {
    shutdown()
    configuration = config
    guard authKey != nil || FileManager.default.fileExists(atPath: directory.appending(path: "tailscaled.state").path) else {
      return publish(.needsKey)
    }
    publish(.starting)
    do {
      try prepareDirectory()
      if authKey != nil { try discardNetworkMap() }
    } catch {
      return publish(.error("storage"))
    }
    let node = tailscale_new()
    handle = node
    guard tailscale_set_logfd(node, -1) == 0,
          tailscale_set_dir(node, directory.path) == 0,
          tailscale_set_hostname(node, config.hostname) == 0,
          authKey.map({ tailscale_set_authkey(node, $0) }) ?? 0 == 0,
          tailscale_start(node) == 0 else {
      shutdown()
      return publish(.error("start"))
    }
    // Close may interrupt Up, but must never race Start. The queue serializes Start and Close.
    DispatchQueue.global(qos: .userInitiated).async { [self] in
      let result = tailscale_up(node)
      queue.async { [self] in
        guard handle == node else { return }
        guard result == 0 else {
          var error = [CChar](repeating: 0, count: 512)
          tailscale_errmsg(node, &error, error.count)
          let detail = String(cString: error).lowercased()
          let needsKey = detail.contains("authkey") || detail.contains("auth key")
            || detail.contains("key expired") || backendState(node) == "NeedsLogin"
          shutdown()
          return publish(needsKey ? .needsKey : .error("start"))
        }
        nodeReady(node)
      }
    }
    pollLogin(node, hasKey: authKey != nil, began: .now())
  }

  // Up waits indefinitely for approval. NeedsLogin also occurs briefly during a valid enrollment.
  // A saved identity keeps trying after the timeout, so it joins once the network is back.
  private func pollLogin(_ node: Int32, hasKey: Bool, began: DispatchTime) {
    queue.asyncAfter(deadline: .now() + 1) { [self] in
      guard handle == node, !getStatus().isRunning else { return }
      let state = backendState(node)
      if state == "NeedsMachineAuth" {
        publish(.needsApproval)
        return
      }
      if state == "NeedsLogin", DispatchTime.now() >= began + (hasKey ? 20 : 3) {
        shutdown()
        return publish(.needsKey)
      }
      if DispatchTime.now() >= began + 45 {
        if hasKey { shutdown() }
        publish(.error("start"))
        if hasKey { return }
      }
      pollLogin(node, hasKey: hasKey, began: began)
    }
  }

  private func backendState(_ node: Int32) -> String? {
    var result: UnsafeMutablePointer<CChar>?
    guard tailscale_status_json(node, &result) == 0, let result else { return nil }
    defer { free(result) }
    let data = Data(bytesNoCopy: result, count: strlen(result), deallocator: .none)
    struct Backend: Decodable { let BackendState: String; let AuthURL: String }
    guard let backend = try? JSONDecoder().decode(Backend.self, from: data) else { return nil }
    // A node started from a cached map still says Running after the control server asks it to sign in.
    if backend.BackendState == "Running", !backend.AuthURL.isEmpty { return "NeedsLogin" }
    return backend.BackendState
  }

  private func nodeReady(_ node: Int32) {
    guard let config = configuration else { return }
    var ips = [CChar](repeating: 0, count: 256)
    guard tailscale_getips(node, &ips, ips.count) == 0,
          let ip = String(cString: ips).split(separator: ",").first else {
      shutdown()
      return publish(.error("start"))
    }
    reconcile(node, config: config, ip: String(ip), previous: [])
  }

  // Keep the node and all unchanged listeners alive when one environment joins or leaves.
  private func reconcile(_ node: Int32, config: Config, ip: String, previous: [RouteStatus]) {
    let desired = Set(config.routes)
    for route in forwarders.keys where !desired.contains(route) {
      forwarders.removeValue(forKey: route)?.stop()
      wakeOnReady.remove(route)
    }
    let old = Dictionary(uniqueKeysWithValues: previous.map { ($0.route, $0) })
    let routes = config.routes.map { route in
      if let previous = old[route], previous.ready { return previous }
      return RouteStatus(route: route)
    }
    publish(.running(ip, routes))
    if routes.isEmpty {
      pathMonitor?.cancel()
      pathMonitor = nil
      return
    }
    for state in routes {
      let route = state.route
      if let existing = forwarders[route] {
        if old[route]?.error != nil { existing.listen(recheck: true) }
        continue
      }
      let listener = TailnetForwarder(node: node, route: route) { [weak self] source, error in
        self?.queue.async { [weak self] in
          guard let self, self.forwarders[route] === source else { return }
          self.routeChanged(node, route: route, error: error)
        }
      }
      forwarders[route] = listener
      listener.listen()
    }
    guard pathMonitor == nil else { return }
    let monitor = NWPathMonitor()
    pathMonitor = monitor
    monitor.pathUpdateHandler = { [weak self, weak monitor] path in
      guard let self, let monitor, self.pathMonitor === monitor, path.status == .satisfied else { return }
      for listener in self.forwarders.values { listener.listen(recheck: true) }
    }
    monitor.start(queue: queue)
  }

  private func routeChanged(_ node: Int32, route: Route, error: String?) {
    guard case let .running(ip, previous) = getStatus(),
          let index = previous.firstIndex(where: { $0.route == route }) else { return }
    // A cached map reports Running before the control server can reject this device.
    if error != nil {
      switch backendState(node) {
      case "NeedsLogin":
        shutdown()
        return publish(.needsKey)
      case "NeedsMachineAuth":
        return publish(.needsApproval)
      default: break
      }
    }
    let wake = wakeOnReady.remove(route) != nil || !previous[index].ready
    var routes = previous
    routes[index] = RouteStatus(route: route, ready: error == nil, error: error)
    publish(.running(ip, routes), readyOrigin: wake && error == nil ? route.localUrl : nil)
  }

  func foreground() {
    queue.async { [self] in
      guard let config = configuration, let handle, getStatus().isRunning else { return }
      switch backendState(handle) {
      case "Running":
        wakeOnReady.formUnion(forwarders.keys)
        for listener in forwarders.values { listener.listen(recheck: true) }
      case "NeedsLogin":
        shutdown()
        publish(.needsKey)
      default:
        boot(config, authKey: nil)
      }
    }
  }

  private func prepareDirectory() throws {
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
    )
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var path = directory
    try path.setResourceValues(values)
  }

  // With a cached map, Up would succeed before the control server has accepted the new key.
  private func discardNetworkMap() throws {
    let cache = directory.appending(path: "profile-data", directoryHint: .isDirectory)
    guard FileManager.default.fileExists(atPath: cache.path) else { return }
    try FileManager.default.removeItem(at: cache)
  }

  private func shutdown() {
    pathMonitor?.cancel()
    pathMonitor = nil
    wakeOnReady.removeAll()
    for listener in forwarders.values { listener.stop() }
    forwarders.removeAll()
    configuration = nil
    guard let handle else { return }
    #if os(iOS)
    let task = DispatchQueue.main.sync { TailnetCloseTask() }
    defer { DispatchQueue.main.async { task.end() } }
    #endif
    tailscale_close(handle)
    self.handle = nil
  }

  func stop(reset: Bool = false, done: @escaping () -> Void) {
    queue.async { [self] in
      defer { done() }
      shutdown()
      if reset, FileManager.default.fileExists(atPath: directory.path) {
        do { try FileManager.default.removeItem(at: directory) }
        catch { return publish(.error("storage")) }
      }
      publish(.off)
    }
  }
}

#if os(iOS)
/// Suspending the Go runtime halfway through Close can leave the node only partly torn down.
@MainActor private final class TailnetCloseTask {
  private var id = UIBackgroundTaskIdentifier.invalid

  init() {
    id = UIApplication.shared.beginBackgroundTask(withName: "Close Tailscale") { [weak self] in
      self?.end()
    }
  }

  func end() {
    guard id != .invalid else { return }
    UIApplication.shared.endBackgroundTask(id)
    id = .invalid
  }
}
#endif
