import Testing
@testable import CmuxGit

@Suite("Git tracked path list")
struct GitTrackedPathListTests {
    @Test("Packed paths read back whole and in order")
    func roundTrip() {
        let paths = ["/repo/a.swift", "/repo/Sources/é.swift", "/repo/Sources/日本.txt", "/repo/z"]
        let list = GitTrackedPathList(paths, root: "/repo/")
        #expect(Array(list) == paths)
        #expect(list.count == 4)
        #expect(list[2] == paths[2])
    }

    @Test("An empty list has no elements")
    func empty() {
        let list = GitTrackedPathList([String](), root: "/repo/")
        #expect(list.isEmpty)
        #expect(Array(list).isEmpty)
    }

    @Test("Filtering finds exact files and changed parent folders")
    func filtering() {
        let descriptor = GitWorkspaceMetadataWatchDescriptor(
            repositoryRoot: "/repo",
            watchedPaths: ["/repo"],
            gitMetadataPaths: ["/repo/.git/index"],
            trackedEntryPaths: GitTrackedPathList(
                ["/repo/README.md", "/repo/Sources/App.swift", "/repo/Sources/Z.swift"],
                root: "/repo/"
            ),
            acceptsAllWorkTreeEvents: false,
            eventCoalescingInterval: .seconds(1),
            eventFilterIdentity: "id"
        )
        #expect(descriptor.containsRelevantChange(path: "/repo/Sources/App.swift"))
        #expect(descriptor.containsRelevantChange(path: "/repo/Sources"))
        #expect(!descriptor.containsRelevantChange(path: "/repo/Sources/App.swift.tmp"))
        #expect(!descriptor.containsRelevantChange(path: "/repo/build/out.o"))
    }
}
