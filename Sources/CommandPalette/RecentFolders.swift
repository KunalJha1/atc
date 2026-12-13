import Foundation

/// The folders worked in lately, newest first, for the Cmd+P list.
///
/// `atc-recent` owns the list: it records folders as shells visit them and adds
/// VS Code's recent folders. This reads what it prints and reports new visits.
@MainActor
final class RecentFolders {
    static let shared = RecentFolders()

    private(set) var paths: [String]
    /// Changes whenever `paths` does.
    private(set) var revision = 0

    private let tool = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".local/bin/atc-recent")

    /// Starts from the saved list, so the first Cmd+P already has it. `refresh`
    /// then adds what was opened in VS Code since.
    private init() {
        paths = Self.saved()
    }

    /// The saved list, newest first, without folders that are gone.
    nonisolated static func saved() -> [String] {
        let list = NSHomeDirectory() + "/.local/share/atc-recent/dirs"
        guard let text = try? String(contentsOfFile: list, encoding: .utf8) else { return [] }
        var isDirectory: ObjCBool = false
        return text.split(separator: "\n").map(String.init).filter {
            FileManager.default.fileExists(atPath: $0, isDirectory: &isDirectory) && isDirectory.boolValue
        }
    }

    /// Reads the list again and calls `onChange` if it is different.
    func refresh(onChange: @escaping @MainActor () -> Void) {
        Task {
            let latest = await Self.run(tool, ["list"])
                .split(separator: "\n").map(String.init)
            guard !latest.isEmpty, latest != paths else { return }
            paths = latest
            revision &+= 1
            onChange()
        }
    }

    func recordVisit(to path: String) {
        Task { _ = await Self.run(tool, ["add", path]) }
    }

    /// `path` as people write it, with `~` for the home folder.
    static func displayPath(_ path: String) -> String {
        (path as NSString).abbreviatingWithTildeInPath
    }

    private nonisolated static func run(_ tool: URL, _ arguments: [String]) async -> String {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                let process = Process()
                let output = Pipe()
                process.executableURL = tool
                process.arguments = arguments
                process.standardInput = FileHandle.nullDevice
                process.standardOutput = output
                process.standardError = FileHandle.nullDevice
                do {
                    try process.run()
                } catch {
                    continuation.resume(returning: "")
                    return
                }
                let data = output.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                continuation.resume(returning: String(decoding: data, as: UTF8.self))
            }
        }
    }
}
