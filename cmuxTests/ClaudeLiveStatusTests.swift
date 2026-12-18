import Foundation
import Testing

#if canImport(cmux_DEV)
@testable import cmux_DEV
#elseif canImport(cmux)
@testable import cmux
#endif

@Suite("Claude live status")
struct ClaudeLiveStatusTests {
    /// A terminal whose own chat moved to the background as job "moved".
    private func status(otherNames: [String]) throws -> ClaudeLiveStatus {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("claude-live-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        func write(_ object: [String: Any], to path: String) throws {
            let url = root.appendingPathComponent(path)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: object).write(to: url)
        }
        try write(["pid": 1, "sessionId": "own", "status": "idle", "name": "Moved", "parkedJobId": "moved"], to: "sessions/1.json")
        try write(["pid": 2, "sessionId": "moved", "status": "idle", "name": "Moved", "jobId": "moved"], to: "sessions/2.json")
        for (index, name) in otherNames.enumerated() {
            let job = "other\(index)"
            try write(["pid": 10 + index, "sessionId": job, "status": "busy", "name": name, "jobId": job], to: "sessions/\(10 + index).json")
            try write(["state": "working", "fan": [["id": "a", "kind": "agent", "label": "Review", "startedAt": 1000.0]]], to: "jobs/\(job)/state.json")
        }
        return ClaudeLiveStatus.read(from: root, isAlive: { _ in true }, ttyName: { $0 < 10 ? "ttys00\($0)" : nil })
    }

    @Test("A chat no hook reported is found by its terminal", arguments: [
        ("ttys001", "moved"), ("/dev/ttys001", "moved"), ("ttys002", nil), ("ttys009", nil), ("", nil),
    ])
    func findsAnUnreportedChat(ttyName: String, sessionID: String?) throws {
        #expect(try status(otherNames: []).chat(ttyName: ttyName)?.sessionID == sessionID)
    }

    @Test("A terminal showing another background chat reports that chat and its subagents")
    func followsTheChatOnScreen() throws {
        let chat = try status(otherNames: ["Orchestrate"]).chat(sessionID: "own", pid: 1, terminalTitle: "✳ Orchestrate")
        #expect(chat?.sessionID == "other0")
        #expect(chat?.status == "busy")
        #expect(chat?.subagents?.map(\.label) == ["Review"])
    }

    @Test("Without one clear match it stays on the chat that moved", arguments: [
        (["Orchestrate"], "✳ Moved"),
        (["Orchestrate"], "zsh"),
        (["Orchestrate"], ""),
        (["Moved"], "Moved"),
        (["Same", "Same"], "Same"),
    ])
    func keepsTheMovedChat(otherNames: [String], title: String) throws {
        let chat = try status(otherNames: otherNames).chat(sessionID: "own", pid: 1, terminalTitle: title)
        #expect(chat?.sessionID == "moved")
    }
}
