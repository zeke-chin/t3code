import CTailscale
import Foundation
import Network

/// One listener, one fixed peer. All listener and pipe state belongs to the I/O queue.
final class TailnetForwarder {
  let route: TailnetNode.Route

  // A timed-out C call can outlive both its local socket and the node that started it.
  private static let dials: OperationQueue = {
    let queue = OperationQueue()
    queue.name = "com.t3tools.tailnet.dial"
    queue.qualityOfService = .userInitiated
    queue.maxConcurrentOperationCount = 12
    return queue
  }()

  private struct Pending {
    let local: NWConnection?
    let operation: BlockOperation
    let deadline: DispatchSourceTimer

    func cancel() {
      deadline.cancel()
      operation.cancel()
      local?.cancel()
    }
  }

  private let queue = DispatchQueue(label: "com.t3tools.tailnet.forwarder")
  private let node: Int32
  private let onStatus: (TailnetForwarder, String?) -> Void
  private var listener: NWListener?
  private var pending: [UUID: Pending] = [:]
  private var pipes: [UUID: TailnetPipe] = [:]

  init(node: Int32, route: TailnetNode.Route, onStatus: @escaping (TailnetForwarder, String?) -> Void) {
    self.node = node
    self.route = route
    self.onStatus = onStatus
  }

  func listen(recheck: Bool = false) {
    queue.async { [self] in
      if listener?.state == .ready {
        if recheck { dial(nil) }
        return
      }
      if listener?.state == .setup { return }
      listener?.cancel()
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = .hostPort(
        host: "127.0.0.1", port: NWEndpoint.Port(rawValue: route.localPort)!
      )
      guard let next = try? NWListener(using: parameters) else {
        return onStatus(self, "listener")
      }
      listener = next
      next.stateUpdateHandler = { [weak self, weak next] state in
        guard let self, let next, self.listener === next else { return }
        switch state {
        case .ready: self.dial(nil)
        case .failed(let error):
          self.onStatus(self, error == .posix(.EADDRINUSE) ? "portInUse" : "listener")
        default: break
        }
      }
      next.newConnectionHandler = { [weak self, weak next] connection in
        guard let self, let next, self.listener === next else { return connection.cancel() }
        self.dial(connection)
      }
      next.start(queue: queue)
    }
  }

  func stop() {
    queue.sync {
      listener?.cancel()
      listener = nil
      for connection in pending.values { connection.cancel() }
      pending.removeAll()
      for pipe in pipes.values { pipe.close() }
      pipes.removeAll()
    }
  }

  // A probe (no local connection) distinguishes an online node from a reachable Mac before pairing.
  private func dial(_ connection: NWConnection?) {
    if connection == nil, pending.values.contains(where: { $0.local == nil }) { return }
    guard pending.count < 64, pipes.count + pending.count < 128 else {
      connection?.cancel()
      return onStatus(self, "busy")
    }
    let id = UUID()
    let deadline = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
    deadline.schedule(deadline: .now() + 10)
    deadline.setEventHandler { [weak self] in
      guard let self, let expired = self.pending.removeValue(forKey: id) else { return }
      expired.cancel()
      self.onStatus(self, "unreachable")
    }
    let operation = BlockOperation { [weak self, node, route, queue] in
      var fd: Int32 = -1
      let result = t3_tailnet_dial(node, route.target, &fd)
      queue.async { [weak self, fd] in
        guard let self, let dial = self.pending.removeValue(forKey: id) else {
          if result == 0 { Darwin.close(fd) }
          return
        }
        dial.deadline.cancel()
        if result != 0 {
          dial.local?.cancel()
          let failure = switch result {
          case ECONNREFUSED: "refused"
          case EACCES: "tls"
          case ENOENT: "peer"
          case EMFILE: "busy"
          default: "unreachable"
          }
          return self.onStatus(self, failure)
        }
        guard let local = dial.local else {
          Darwin.close(fd)
          return self.onStatus(self, nil)
        }
        let pipe = TailnetPipe(local: local, fd: fd, queue: queue) { [weak self] in
          self?.pipes[id] = nil
        }
        self.pipes[id] = pipe
        pipe.start()
        self.onStatus(self, nil)
      }
    }
    pending[id] = Pending(local: connection, operation: operation, deadline: deadline)
    deadline.activate()
    Self.dials.addOperation(operation)
  }
}

/// Each direction waits for its previous write. A FIN closes only that direction.
private final class TailnetPipe {
  private let local: NWConnection
  private let fd: Int32
  private let queue: DispatchQueue
  private let onClose: () -> Void
  private let reader: DispatchSourceRead
  private let writer: DispatchSourceWrite
  private let cancelled = DispatchGroup()
  private var reading = false
  private var writing = false
  private var closed = false
  private var localEnded = false
  private var remoteEnded = false
  private var pendingWrite = Data()
  private var finishingWrite = false
  private static let chunk = 64 * 1024

  init(local: NWConnection, fd: Int32, queue: DispatchQueue, onClose: @escaping () -> Void) {
    self.local = local
    self.fd = fd
    self.queue = queue
    self.onClose = onClose
    reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    writer = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: queue)
  }

  func start() {
    cancelled.enter()
    reader.setCancelHandler { [cancelled] in cancelled.leave() }
    cancelled.enter()
    writer.setCancelHandler { [cancelled] in cancelled.leave() }
    var on: Int32 = 1
    guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout.size(ofValue: on))) == 0,
          fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else { return close() }
    local.stateUpdateHandler = { [weak self] state in
      switch state {
      case .failed, .cancelled: self?.close()
      default: break
      }
    }
    local.start(queue: queue)
    reader.setEventHandler { [weak self] in self?.readRemote() }
    writer.setEventHandler { [weak self] in self?.flush() }
    reading = true
    reader.resume()
    readLocal()
  }

  private func readLocal() {
    local.receive(minimumIncompleteLength: 1, maximumLength: Self.chunk) { [weak self] data, _, eof, error in
      guard let self, !self.closed else { return }
      guard error == nil else { return self.close() }
      self.pendingWrite = data ?? Data()
      self.finishingWrite = eof
      self.flush()
    }
  }

  private func flush() {
    guard !closed else { return }
    while !pendingWrite.isEmpty {
      let n = pendingWrite.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
      if n < 0, errno == EINTR { continue }
      if n < 0, errno == EAGAIN {
        if !writing {
          writing = true
          writer.resume()
        }
        return
      }
      guard n > 0 else { return close() }
      pendingWrite.removeFirst(n)
    }
    if writing {
      writing = false
      writer.suspend()
    }
    if finishingWrite {
      shutdown(fd, SHUT_WR)
      localEnded = true
      if remoteEnded { close() }
    } else {
      readLocal()
    }
  }

  private func readRemote() {
    guard !closed else { return }
    var data = Data(count: Self.chunk)
    let n = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
    if n < 0, errno == EINTR || errno == EAGAIN { return }
    guard n >= 0 else { return close() }
    reading = false
    reader.suspend()
    data.count = n
    local.send(
      content: n == 0 ? nil : data, contentContext: n == 0 ? .finalMessage : .defaultMessage,
      isComplete: true, completion: .contentProcessed { [weak self] error in
        guard let self, !self.closed else { return }
        guard error == nil else { return self.close() }
        if n == 0 {
          self.remoteEnded = true
          if self.localEnded { self.close() }
        } else {
          self.reading = true
          self.reader.resume()
        }
      }
    )
  }

  func close() {
    guard !closed else { return }
    closed = true
    local.cancel()
    shutdown(fd, SHUT_RDWR)
    reader.cancel()
    writer.cancel()
    if !reading { reader.resume() }
    if !writing { writer.resume() }
    // The kernel must release both dispatch sources before the fd number can be reused.
    cancelled.notify(queue: queue) { [fd] in Darwin.close(fd) }
    onClose()
  }
}
