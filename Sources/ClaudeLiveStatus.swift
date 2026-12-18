import CmuxAgentChat
import CmuxMobileHost
import Darwin
import Foundation

/// What each running Claude Code says it is doing, from the files it keeps in
/// `~/.claude`.
///
/// Hooks miss chats that were started by another app, or moved to the
/// background and opened again here, because those still report to the app that
/// started them. These files cover every chat on this Mac.
struct ClaudeLiveStatus: Sendable, Equatable {
    struct Chat: Sendable, Equatable {
        let pid: Int
        let sessionID: String
        /// "busy", "shell" (a background command is running), "idle" or "waiting".
        let status: String
        let since: Date?
        let jobID: String?
        /// The background chat this terminal is showing.
        let parkedJobID: String?
        var name: String?
        /// The terminal it runs in, such as "ttys003".
        var ttyName: String?
        var transcriptPath: String?
        /// Nil unless Claude lists this chat's subagents.
        var subagents: [AgentChatChildRun]?
        var isBlocked = false
    }

    private(set) var chats: [Chat] = []

    /// The chat that a terminal's recorded session is really showing.
    ///
    /// Once a chat has moved to the background, its terminal can open any other
    /// background chat from Claude's list. Claude still reports the one that
    /// moved, and only the terminal's title names the one on screen.
    func chat(sessionID: String, pid: Int?, terminalTitle: String? = nil) -> Chat? {
        guard let own = chats.first(where: { $0.sessionID == sessionID })
            ?? chats.first(where: { $0.pid == pid }) else { return nil }
        guard let job = own.parkedJobID else { return own }
        let parked = chats.first { $0.jobID == job }
        // Claude puts a status symbol before the name.
        let title = String((terminalTitle ?? "").drop { !$0.isLetter && !$0.isNumber })
        if !title.isEmpty, parked?.name != title {
            let named = chats.filter { $0.jobID != nil && $0.name == title }
            if named.count == 1 { return named[0] }
        }
        return parked ?? own
    }

    /// The chat in a terminal that no hook reported, such as one started while
    /// the app was too busy to answer.
    func chat(ttyName: String, terminalTitle: String? = nil) -> Chat? {
        let tty = Self.shortTTYName(ttyName)
        guard !tty.isEmpty, let own = chats
            .filter({ $0.jobID == nil && $0.ttyName == tty })
            .max(by: { ($0.since ?? .distantPast) < ($1.since ?? .distantPast) }) else { return nil }
        return chat(sessionID: own.sessionID, pid: own.pid, terminalTitle: terminalTitle)
    }

    private static func shortTTYName(_ name: String) -> String {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.hasPrefix("/dev/") ? String(name.dropFirst(5)) : name
    }

    /// The terminal a process is attached to.
    static func ttyName(ofProcess pid: Int) -> String? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.stride)
        guard proc_pidinfo(pid_t(pid), PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.e_tdev != UInt32.max else { return nil }
        var name = [CChar](repeating: 0, count: 128)
        guard devname_r(dev_t(bitPattern: info.e_tdev), S_IFCHR, &name, Int32(name.count)) != nil else { return nil }
        return String(decoding: name.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
    }

    static func read(
        from root: URL,
        isAlive: (Int) -> Bool = { kill(pid_t($0), 0) == 0 || errno == EPERM },
        ttyName: (Int) -> String? = Self.ttyName(ofProcess:)
    ) -> Self {
        let sessions = root.appendingPathComponent("sessions", isDirectory: true)
        let files = (try? FileManager.default.contentsOfDirectory(at: sessions, includingPropertiesForKeys: nil)) ?? []
        var result = Self()
        for file in files where file.pathExtension == "json" {
            guard let entry = object(at: file),
                  let pid = entry["pid"] as? Int, isAlive(pid),
                  let sessionID = entry["sessionId"] as? String,
                  let status = entry["status"] as? String else { continue }
            var chat = Chat(
                pid: pid, sessionID: sessionID, status: status,
                since: date(entry["statusUpdatedAt"]),
                jobID: entry["jobId"] as? String, parkedJobID: entry["parkedJobId"] as? String,
                name: entry["name"] as? String,
                ttyName: ttyName(pid)
            )
            // The id names a folder, so take nothing that could leave it.
            if let job = chat.jobID, job.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" }),
               let state = object(at: root.appendingPathComponent("jobs/\(job)/state.json")) {
                chat.isBlocked = state["state"] as? String == "blocked"
                chat.transcriptPath = state["linkScanPath"] as? String
                let running = (state["fan"] as? [[String: Any]]) ?? []
                chat.subagents = running.compactMap { item in
                    guard item["kind"] as? String == "agent", let id = item["id"] as? String,
                          let startedAt = date(item["startedAt"]) else { return nil }
                    return AgentChatChildRun(
                        id: id, label: item["label"] as? String, startedAt: startedAt, endedAt: date(item["doneAt"])
                    )
                }
            }
            result.chats.append(chat)
        }
        return result
    }

    private static func object(at url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    private static func date(_ milliseconds: Any?) -> Date? {
        (milliseconds as? Double).map { Date(timeIntervalSince1970: $0 / 1000) }
    }
}

/// Keeps the status fresh while a sidebar is asking for it.
@MainActor
final class ClaudeLiveStatusReader {
    static let shared = ClaudeLiveStatusReader()

    private var latest = ClaudeLiveStatus()
    private var readAt = Date.distantPast
    private var isReading = false

    /// The last status read. Starts another read when that is a second old.
    func status(now: Date = Date()) -> ClaudeLiveStatus {
        if !isReading, now.timeIntervalSince(readAt) >= 0.9 {
            isReading = true
            Task {
                let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude", isDirectory: true)
                latest = await Task.detached(priority: .utility) { ClaudeLiveStatus.read(from: root) }.value
                readAt = Date()
                isReading = false
            }
        }
        return latest
    }
}

extension ClaudeLiveStatus.Chat {
    /// The sidebar's status, or nil to keep what hooks reported.
    func sidebarStatus(hook: ChatAgentState) -> (status: String, since: Date?)? {
        if isBlocked || status == "waiting" { return ("needs_input", since) }
        // A question asked after this status was written is still open.
        if case .needsInput(let asked) = hook, asked > since ?? .distantPast { return nil }
        switch status {
        case "busy", "shell": return ("working", since)
        case "idle": return ("idle", nil)
        default: return nil
        }
    }
}
