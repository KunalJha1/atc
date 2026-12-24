import Foundation

/// One event read back from the event log, as the line it was written as.
struct CmuxRetainedEvent: Sendable {
    let sequence: Int64
    let line: Data

    init(sequence: Int64, line: Data) {
        self.sequence = sequence
        self.line = line
    }

    /// Reads a line from the event log. Returns nil unless it is a whole event.
    init?(line: Data) {
        guard String(data: line, encoding: .utf8) != nil,
              let object = Self.decode(line),
              object["type"] as? String == "event",
              let sequence = CmuxEventBus.int64(object["seq"]),
              sequence > 0 else { return nil }
        self.init(sequence: sequence, line: line)
    }

    var object: [String: Any]? { Self.decode(line) }

    /// A copy that no longer holds on to the file its line was sliced from.
    func detached() -> Self {
        Self(sequence: sequence, line: Data(Array(line)))
    }

    static func decode(_ line: Data) -> [String: Any]? {
        try? JSONSerialization.jsonObject(with: line) as? [String: Any]
    }
}
