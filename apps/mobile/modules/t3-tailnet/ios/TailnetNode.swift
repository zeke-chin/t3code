import CTailscale
import Foundation
import Network
#if os(iOS)
import UIKit
#endif

final class TailnetNode {
  static let shared = TailnetNode()

  struct Config: Equatable {
    let hostname: String
    let target: String

    var isValid: Bool {
      guard hostname.wholeMatch(of: #/[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?/#) != nil else { return false }
      if target.isEmpty { return true }
      let parts = target.split(separator: ":", omittingEmptySubsequences: false)
      guard parts.count == 2, let address = IPv4Address(String(parts[0])),
            address.rawValue.map(String.init).joined(separator: ".") == parts[0],
            address.rawValue[0] == 100, (64...127).contains(address.rawValue[1]),
            let port = UInt16(parts[1]), port > 0, String(port) == parts[1] else { return false }
      return true
    }
  }

  enum Status: Equatable {
    case off, starting, needsApproval, needsKey
    case running(String, target: String? = nil, routeError: String? = nil)
    case error(String)

    var isRunning: Bool {
      if case .running = self { return true }
      return false
    }

    var event: [String: String] {
      switch self {
      case .off: return ["state": "off"]
      case .starting: return ["state": "starting"]
      case .needsApproval: return ["state": "needsApproval"]
      case .needsKey: return ["state": "needsKey"]
      case let .running(ip, target, routeError):
        var result = ["state": "running", "ip": ip]
        if let target {
          result["target"] = target
          if let routeError { result["routeError"] = routeError }
          else { result["localUrl"] = TailnetForwarder.localUrl }
        }
        return result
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
  private var notifyOnReady = false
  private var forwarder: TailnetForwarder?
  private let directory = URL.applicationSupportDirectory.appending(path: "t3-tailnet", directoryHint: .isDirectory)
  private var observer: ((Status) -> Void)?

  func observe(_ observer: @escaping (Status) -> Void) {
    lock.withLock { self.observer = observer }
  }

  private init() {
    setenv("TS_NO_LOGS_NO_SUPPORT", "true", 1)
  }

  func getStatus() -> Status { lock.withLock { status } }

  private func publish(_ value: Status) {
    let notify = lock.withLock { () -> ((Status) -> Void)? in
      let wake = notifyOnReady && value.isRunning
      if wake { notifyOnReady = false }
      guard wake || value != status else { return nil }
      status = value
      return observer
    }
    notify?(value)
  }

  func start(_ config: Config, authKey: String?, done: @escaping () -> Void) {
    queue.async { [self] in
      defer { done() }
      guard config.isValid else { return publish(.error("config")) }
      if authKey == nil, config.hostname == configuration?.hostname, let handle,
         case let .running(ip, _, error) = getStatus() {
        if config == configuration, error == nil { return }
        configuration = config
        setForwarder(handle, config: config, ip: ip)
        return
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
        nodeReady(node, config: config)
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

  private func nodeReady(_ node: Int32, config: Config) {
    var ips = [CChar](repeating: 0, count: 256)
    guard tailscale_getips(node, &ips, ips.count) == 0,
          let ip = String(cString: ips).split(separator: ",").first else {
      shutdown()
      return publish(.error("start"))
    }
    setForwarder(node, config: config, ip: String(ip))
  }

  // Joining the tailnet is global. Only an environment paired through it needs a listener.
  private func setForwarder(_ node: Int32, config: Config, ip: String) {
    stopForwarder()
    publish(.running(ip))
    guard !config.target.isEmpty else { return }
    let monitor = NWPathMonitor()
    let listener = TailnetForwarder(node: node, target: config.target) { [weak self, weak monitor] error in
      self?.queue.async { [weak self, weak monitor] in
        guard let self, let monitor, self.pathMonitor === monitor else { return }
        // A cached map reports Running before the control server can reject this device.
        if error != nil {
          switch self.backendState(node) {
          case "NeedsLogin":
            self.shutdown()
            return self.publish(.needsKey)
          case "NeedsMachineAuth":
            return self.publish(.needsApproval)
          default: break
          }
        }
        self.publish(.running(ip, target: config.target, routeError: error))
      }
    }
    forwarder = listener
    pathMonitor = monitor
    monitor.pathUpdateHandler = { [weak self, weak monitor] path in
      guard let self, let monitor, self.pathMonitor === monitor, path.status == .satisfied else { return }
      self.forwarder?.listen()
    }
    listener.listen()
    monitor.start(queue: queue)
  }

  func foreground() {
    queue.async { [self] in
      guard let config = configuration, let handle, getStatus().isRunning else { return }
      switch backendState(handle) {
      case "Running":
        guard let forwarder else { return }
        notifyOnReady = true
        forwarder.listen(recheck: true)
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

  private func stopForwarder() {
    pathMonitor?.cancel()
    pathMonitor = nil
    notifyOnReady = false
    forwarder?.stop()
    forwarder = nil
  }

  private func shutdown() {
    stopForwarder()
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
