import ExpoModulesCore
import Foundation

private struct StartOptions: Record {
  @Field var hostname: String = ""
  @Field var target: String = ""
  @Field var localPort: Int = 0
  @Field var authKey: String?
}

public final class T3TailnetModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3Tailnet")
    Events("status")

    OnCreate { [weak self] in
      TailnetNode.shared.observe { [weak self] status in
        self?.sendEvent("status", status.event)
      }
    }

    OnAppEntersForeground { TailnetNode.shared.foreground() }

    Function("isValid") { (hostname: String, target: String) in
      TailnetNode.Config(hostname: hostname, target: target).isValid
    }

    Function("getStatus") { TailnetNode.shared.getStatus().event }

    AsyncFunction("start") { (options: StartOptions, promise: Promise) in
      guard options.localPort == Int(TailnetForwarder.port) else {
        return promise.reject("ERR_TAILNET_PORT", "Unsupported local port")
      }
      let config = TailnetNode.Config(hostname: options.hostname, target: options.target)
      TailnetNode.shared.start(config, authKey: options.authKey) { promise.resolve(nil) }
    }

    AsyncFunction("stop") { (promise: Promise) in
      TailnetNode.shared.stop { promise.resolve(nil) }
    }

    AsyncFunction("reset") { (promise: Promise) in
      TailnetNode.shared.stop(reset: true) { promise.resolve(nil) }
    }
  }
}
