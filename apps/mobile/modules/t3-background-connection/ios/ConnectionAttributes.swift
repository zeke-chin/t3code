import ActivityKit
import Foundation

struct ConnectionAttributes: ActivityAttributes {
  let session: String

  enum Event: String, Codable, CaseIterable { case completed, approval, input, failed }

  struct Row: Codable, Hashable {
    let event: Event?
    let path: String
    let title: String
    let project: String
    let attention: String?
    let startedAt: Double?
  }

  struct Labels: Codable, Hashable {
    let stop: String
    let confirm: String
    let cancel: String
    let continued: String
    let stale: String
    let working: String?
    let waiting: String?
  }

  struct Snapshot: Codable, Hashable {
    let host: String
    let route: String
    let phase: String
    let status: String
    let message: String
    let count: Int
    let waitingCount: Int?
    let summary: String
    let labels: Labels
    var highlight: Row?
    var rows: [Row]
  }

  enum Mode: String, Codable { case status, count, timer, off }

  struct ContentState: Codable, Hashable {
    var snapshot: Snapshot
    let mode: Mode
    let deadline: Date?
    let confirming: Bool
  }
}
