import Foundation
import Testing
import CmuxTerminalCore

@Suite struct TerminalPlainClickFileResolverTests {
    private let report = "/Users/dev/app/.dev/tophat/2026-12-13/BUGS.md"

    private func resolver(_ existing: Set<String>) -> TerminalPlainClickFileResolver {
        TerminalPlainClickFileResolver(
            resolver: TerminalPathResolver(fileExists: { existing.contains($0) }),
            opensPath: { path, isFileURL in isFileURL || path.hasSuffix(".md") }
        )
    }

    /// Clicks the first character of `target` in `rows`.
    private func click(_ target: String, in rows: [String], columns: Int = 100, existing: Set<String>) throws -> String? {
        let row = try #require(rows.firstIndex { $0.contains(target) })
        let range = try #require(rows[row].range(of: target))
        return resolver(existing).path(
            row: row,
            column: rows[row].distance(from: rows[row].startIndex, to: range.lowerBound),
            columns: columns,
            cwd: "/Users/dev/app",
            text: { rows.indices.contains($0) ? rows[$0] : nil }
        )
    }

    @Test(arguments: [
        "  file:///Users/dev/app/.dev/tophat/2026-12-13/BUGS.md",
        "  /Users/dev/app/.dev/tophat/2026-12-13/BUGS.md",
        "see `.dev/tophat/2026-12-13/BUGS.md`.",
        "[bugs](.dev/tophat/2026-12-13/BUGS.md),",
        "the list (.dev/tophat/2026-12-13/BUGS.md:12)",
    ])
    func opensMarkdownHoweverItIsWritten(_ line: String) throws {
        #expect(try click("BUGS", in: [line], existing: [report]) == report)
    }

    @Test func opensOtherFilesOnlyWhenWrittenAsLinks() throws {
        let video = "/Users/dev/app/run.webm"
        #expect(try click("run", in: ["file:///Users/dev/app/run.webm"], existing: [video]) == video)
        #expect(try click("run", in: ["/Users/dev/app/run.webm"], existing: [video]) == nil)
    }

    @Test func leavesOrdinaryTextAndMissingFilesAlone() throws {
        #expect(try click("src", in: ["src holds the code"], existing: ["/Users/dev/app/src"]) == nil)
        #expect(try click("gone", in: ["see docs/gone.md"], existing: []) == nil)
        #expect(try click("see", in: ["see /Users/dev/app/a.md"], existing: ["/Users/dev/app/a.md"]) == nil)
    }

    @Test func leavesWebLinksAlone() throws {
        let readme = "/Users/dev/app/README.md"
        #expect(try click("README", in: ["https://example.com/README.md"], existing: [readme]) == nil)
        #expect(try click("README", in: [
            "  https://example.com/a/long/path/that/fi",
            "  README.md",
        ], columns: 42, existing: [readme]) == nil)
    }

    @Test(arguments: ["file:///Users", "ophat", "BUGS"])
    func followsAPathWrappedByTheProgram(_ target: String) throws {
        let rows = [
            "  The bug list",
            "  file:///Users/dev/app/.dev/t",
            "  ophat/2026-12-13/BUGS.md",
            "  The video",
        ]
        #expect(try click(target, in: rows, columns: 32, existing: [report]) == report)
    }

    @Test func prefersTheWrappedPathOverAFileOfTheSameName() throws {
        let rows = ["  /Users/dev/app/packages/one/docs/", "  README.md"]
        let wrapped = "/Users/dev/app/packages/one/docs/README.md"
        let root = "/Users/dev/app/README.md"
        #expect(try click("README", in: rows, columns: 36, existing: [wrapped, root]) == wrapped)
        // With room to spare, these are two separate lines.
        #expect(try click("README", in: rows, columns: 100, existing: [wrapped, root]) == root)
    }
}
