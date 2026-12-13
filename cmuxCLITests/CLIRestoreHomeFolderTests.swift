import Foundation
import Testing

/// `RestoreHomeFolder` is compiled into this target from `CLI/RestoreHomeFolder.swift`.
@Suite("cmux restore: chats started in the home folder")
struct CLIRestoreHomeFolderTests {
    private let root: URL
    private let finder: RestoreHomeFolder

    init() throws {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("restore-home-\(UUID().uuidString)")
        for name in ["app/src", "other", "untrusted"] {
            try FileManager.default.createDirectory(
                at: root.appendingPathComponent(name), withIntermediateDirectories: true
            )
        }
        let projects = ["": true, "app": true, "other": true, "untrusted": false, "deleted": true]
        let config = ["projects": Dictionary(uniqueKeysWithValues: projects.map {
            ($0.key.isEmpty ? root.path : "\(root.path)/\($0.key)", ["hasTrustDialogAccepted": $0.value])
        })]
        self.root = root
        finder = RestoreHomeFolder(home: root.path, claudeConfig: try JSONSerialization.data(withJSONObject: config))
    }

    private func folder(_ names: [String]) -> String? {
        defer { try? FileManager.default.removeItem(at: root) }
        let lines = names.map { #"{"cwd":"\#(root.path)\#($0.isEmpty ? "" : "/" + $0)"}"# }
        return finder.folder(transcript: Data(lines.joined(separator: "\n").utf8))
    }

    @Test func opensWhereMostOfTheWorkHappened() {
        #expect(folder(["", "", "", "other", "app", "app/src"]) == "\(root.path)/app")
    }

    @Test func neverOpensAFolderTheUserHasNotTrusted() {
        #expect(folder(["untrusted", "untrusted", "deleted"]) == nil)
    }

    @Test func staysHomeWithoutAProject() {
        #expect(folder(["", ""]) == nil)
    }
}
