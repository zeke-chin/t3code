import AppIntents
#if !CONNECTION_WIDGET
internal import T3BackgroundConnection
#endif

struct ConnectionActivityIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Background connection"
  static let isDiscoverable = false

  @Parameter(title: "Session") var session: String
  @Parameter(title: "Action") var action: String

  init() {}

  init(session: String, action: String) {
    self.session = session
    self.action = action
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    #if !CONNECTION_WIDGET
    await ConnectionActivity.handle(action, session: session)
    #endif
    return .result()
  }
}
