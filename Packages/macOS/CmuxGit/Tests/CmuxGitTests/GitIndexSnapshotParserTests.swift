import Foundation
import Testing
@testable import CmuxGit

@Suite struct GitIndexSnapshotParserTests {
    /// A version 2 index with these paths.
    private func index(_ paths: [[UInt8]]) -> Data {
        func bigEndian(_ value: UInt32) -> [UInt8] {
            [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: value >> $0) }
        }
        var bytes = Array("DIRC".utf8) + bigEndian(2) + bigEndian(UInt32(paths.count))
        for path in paths {
            var entry = [UInt8](repeating: 0, count: 24) + bigEndian(0o100644)
            entry += [UInt8](repeating: 0, count: 8) + bigEndian(7)
            entry += [UInt8](repeating: 0xab, count: 20)
            entry += [UInt8(path.count >> 8), UInt8(path.count & 0xff)] + path
            entry += [UInt8](repeating: 0, count: 8 - entry.count % 8)
            bytes += entry
        }
        return Data(bytes + [UInt8](repeating: 1, count: 20))
    }

    @Test(arguments: ["a", "a/b.c", "..a/b", "a../b", ".../a", "a/./b", "caf\u{e9}/\u{1f600}"])
    func readsOrdinaryPaths(path: String) throws {
        let entry = try #require(GitIndexSnapshotParser().parse(data: index([Array(path.utf8)]))?.entries.first)
        #expect(entry.path == path)
        #expect(entry.size == 7)
        #expect(entry.objectID == String(repeating: "ab", count: 20))
    }

    @Test(arguments: ["", "/a", "..", "../a", "a/..", "a/../b"])
    func refusesPathsOutsideTheRepository(path: String) {
        #expect(GitIndexSnapshotParser().parse(data: index([Array(path.utf8)])) == nil)
    }

    @Test func refusesPathsThatAreNotUTF8() {
        #expect(GitIndexSnapshotParser().parse(data: index([[0x61, 0xff]])) == nil)
    }

    /// The signature is compared with ones made earlier, so its value must not drift.
    @Test func keepsTheContentSignature() {
        let paths = ["a", "dir/b"].map { Array($0.utf8) }
        #expect(GitIndexSnapshotParser().parse(data: index(paths))?.contentSignature == "36cf9f775fd194e8")
    }
}
