import ExpoModulesCore
import Foundation

private struct RouteOptions: Record {
  @Field var target: String = ""
  @Field var localPort: Int = 0
}

private struct StartOptions: Record {
  @Field var hostname: String = ""
  @Field var routes: [RouteOptions] = []
  @Field var authKey: String?
}

public final class T3TailnetModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3Tailnet")
    Events("status")

    OnCreate { [weak self] in
      TailnetNode.shared.observe { [weak self] status, readyOrigin in
        var event = status.event
        if let readyOrigin { event["readyOrigin"] = readyOrigin }
        self?.sendEvent("status", event)
      }
    }

    OnAppEntersForeground { TailnetNode.shared.foreground() }

    Function("isValidHostname") { (hostname: String) in
      TailnetNode.Config(hostname: hostname, routes: []).isValid
    }

    Function("getStatus") { TailnetNode.shared.getStatus().event }

    AsyncFunction("start") { (options: StartOptions, promise: Promise) in
      let routes = options.routes.compactMap { option in
        UInt16(exactly: option.localPort).map { TailnetNode.Route(target: option.target, localPort: $0) }
      }
      let config = TailnetNode.Config(hostname: options.hostname, routes: routes)
      guard routes.count == options.routes.count, config.isValid else {
        return promise.reject("ERR_TAILNET_CONFIG", "Invalid Tailscale configuration")
      }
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
