import AppKit
import CmuxSettings
import CmuxTerminal
import GhosttyKit
import Testing

#if canImport(cmux_DEV)
@testable import cmux_DEV
#elseif canImport(cmux)
@testable import cmux
#endif

/// Clicks file paths in a program that has the mouse, as Claude Code does.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1)))
struct PlainClickFileLinkTests {
    @Test func clickOpensAMarkdownPathRenderedAndTheProgramNeverSeesIt() async throws {
        try await withFullScreenProgram { page in
            let cell = try page.show(page.file.path)
            page.view.mouseDown(with: try page.mouse(.leftMouseDown, at: cell))
            #expect(!page.view.debugHasPendingLeftMouseReleaseForTesting())
            page.view.mouseUp(with: try page.mouse(.leftMouseUp, at: cell))
            await page.settle()
            let panel = try #require(page.openedMarkdown.first)
            #expect(panel.filePath == page.openedPath)
            #expect(panel.displayMode == .preview)
        }
    }

    @Test func clickOpensAFileLinkAndALabelledLink() async throws {
        // The click lands on the fourth character: a space, then a letter.
        for label in [nil, "the bug list", "bug list"] as [String?] {
            try await withFullScreenProgram { page in
                let url = page.file.absoluteString
                let cell = try page.show(label ?? url, link: label == nil ? nil : url)
                try page.click(cell)
                await page.settle()
                #expect(page.openedMarkdown.map(\.filePath) == [page.openedPath], "label: \(label ?? "none")")
            }
        }
    }

    @Test func commandClickOpensAFileWhosePathTheProgramBrokeAcrossRows() async throws {
        try await withFullScreenProgram { page in
            let routes = FileRouteSettingsStore(defaults: .standard)
            let wasEnabled = routes.supportedFileRouteEnabled
            routes.setSupportedFileRouteEnabled(true)
            defer { routes.setSupportedFileRouteEnabled(wasEnabled) }
            // The first row alone names a folder that exists.
            let folder = page.file.deletingLastPathComponent().path + "/"
            let file = page.file.deletingLastPathComponent().appendingPathComponent("all.png")
            try Data([0x89, 0x50, 0x4E, 0x47]).write(to: file)
            for row in 0...1 {
                let cell = try page.showBroken(folder, "all.png", clicking: row)
                #expect(page.view.resolveWordUnderCursorAsPath(at: cell) == file.standardizedFileURL.path, "row \(row)")
                page.view.desiredFocus = true
                try page.click(cell, flags: .command)
                await page.settle()
                let opened = page.workspace.panels.values.compactMap { $0 as? FilePreviewPanel }
                #expect(opened.map(\.filePath) == [file.standardizedFileURL.path], "row \(row)")
                for panel in opened { _ = page.workspace.closePanel(panel.id, force: true) }
            }
        }
    }

    @Test func draggingAcrossAPathGoesToTheProgram() async throws {
        try await withFullScreenProgram { page in
            let cell = try page.show(page.file.path)
            page.view.mouseDown(with: try page.mouse(.leftMouseDown, at: cell))
            page.view.mouseDragged(with: try page.mouse(.leftMouseDragged, at: cell, dx: 40))
            #expect(page.view.debugHasPendingLeftMouseReleaseForTesting())
            page.view.mouseUp(with: try page.mouse(.leftMouseUp, at: cell, dx: 40))
            #expect(!page.view.debugHasPendingLeftMouseReleaseForTesting())
            await page.settle()
            #expect(page.openedMarkdown.isEmpty)
        }
    }

    @Test func otherTextStillGetsTheClick() async throws {
        try await withFullScreenProgram { page in
            for text in ["plain words", "      \(page.file.path)", "/nonexistent/plan.md", "https://example.com/plan.md"] {
                let cell = try page.show(text)
                page.view.mouseDown(with: try page.mouse(.leftMouseDown, at: cell))
                #expect(page.view.debugHasPendingLeftMouseReleaseForTesting(), "\(text)")
                page.view.mouseUp(with: try page.mouse(.leftMouseUp, at: cell))
                await page.settle()
                #expect(page.openedMarkdown.isEmpty, "\(text)")
            }
        }
    }

    /// A word at the edge of the screen may go on past it, where there is no row.
    @Test func pointingAtTheFirstAndLastRowsIsSafe() async throws {
        try await withFullScreenProgram { page in
            var grid = ghostty_surface_grid_metrics_s()
            try #require(ghostty_surface_grid_metrics(try #require(page.surface.surface), &grid))
            let width = Int(grid.columns), lastRow = Int(grid.rows)
            page.write("\u{1B}[2J\u{1B}[1;1H" + String(repeating: "a", count: width))
            page.write("\u{1B}[\(lastRow);1H" + String(repeating: "b", count: width))
            for row in [0, lastRow - 1] {
                for column in [0, width - 1] {
                    let cell = NSPoint(
                        x: grid.padding_left + (Double(column) + 0.5) * grid.cell_width,
                        y: Double(page.view.bounds.height) - grid.padding_top - (Double(row) + 0.5) * grid.cell_height
                    )
                    page.view.mouseMoved(with: try page.mouse(.mouseMoved, at: cell))
                    try page.click(cell)
                }
            }
            await page.settle()
            #expect(page.openedMarkdown.isEmpty)
        }
    }

    private func withFullScreenProgram(_ body: @MainActor (Page) async throws -> Void) async throws {
#if DEBUG
        try await AppContextSerialGate.withExclusiveAppContext {
            let routes = FileRouteSettingsStore(defaults: .standard)
            let wasEnabled = routes.markdownRouteEnabled
            routes.setMarkdownRouteEnabled(true)
            defer { routes.setMarkdownRouteEnabled(wasEnabled) }
            let folder = URL(fileURLWithPath: "/private/tmp/atc-\(UUID().uuidString.prefix(8))")
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: folder) }
            let file = folder.appendingPathComponent("plan.md")
            try "# The plan\n".write(to: file, atomically: true, encoding: .utf8)

            let harness = try GhosttyWorkspaceActionTestHarness()
            defer { harness.close() }
            let surface = try await harness.startTerminal()
            let workspace = try #require(harness.manager.selectedWorkspace)
            let page = Page(
                surface: surface, view: surface.hostedView.surfaceView,
                window: harness.window, workspace: workspace, file: file
            )
            page.write("\u{1B}[?1049h\u{1B}[?1000h\u{1B}[?1002h\u{1B}[?1006h")
            let runtime = try #require(surface.surface)
            try #require(ghostty_surface_mouse_captured(runtime))
            // The grid is unknown until the terminal has settled on its size.
            var grid = ghostty_surface_grid_metrics_s()
            for _ in 0..<100 where !ghostty_surface_grid_metrics(runtime, &grid) {
                try await Task.sleep(for: .milliseconds(20))
            }
            try await body(page)
        }
#else
        Issue.record("Terminal mouse coverage is only available in DEBUG")
#endif
    }

    @MainActor
    private struct Page {
        let surface: TerminalSurface
        let view: GhosttyNSView
        let window: NSWindow
        let workspace: Workspace
        let file: URL

        var openedMarkdown: [MarkdownPanel] { workspace.panels.values.compactMap { $0 as? MarkdownPanel } }

        /// The app shortens `/private/tmp` to `/tmp`.
        var openedPath: String { file.standardizedFileURL.path }

        func write(_ text: String) {
            guard let runtime = surface.surface else { return }
            text.withCString { ghostty_surface_process_output(runtime, $0, UInt(text.utf8.count)) }
        }

        /// Prints `text` near the top and returns the middle of its fourth cell.
        func show(_ text: String, link: String? = nil) throws -> NSPoint {
            let linked = link.map { "\u{1B}]8;;\($0)\u{1B}\\\(text)\u{1B}]8;;\u{1B}\\" } ?? text
            write("\u{1B}[2J\u{1B}[5;3H\(linked)")
            var grid = ghostty_surface_grid_metrics_s()
            try #require(ghostty_surface_grid_metrics(try #require(surface.surface), &grid))
            return NSPoint(
                x: grid.padding_left + 5.5 * grid.cell_width,
                y: Double(view.bounds.height) - grid.padding_top - 4.5 * grid.cell_height
            )
        }

        /// Prints `head` up to the right edge and `tail` indented on the next
        /// row, as Claude Code wraps a long path. Returns a cell in one of them.
        func showBroken(_ head: String, _ tail: String, clicking row: Int) throws -> NSPoint {
            var grid = ghostty_surface_grid_metrics_s()
            try #require(ghostty_surface_grid_metrics(try #require(surface.surface), &grid))
            let start = Int(grid.columns) - head.count
            try #require(start > 2)
            write("\u{1B}[2J\u{1B}[5;\(start + 1)H\(head)\u{1B}[6;3H\(tail)")
            let column = Double(row == 0 ? start : 2) + 3.5
            return NSPoint(
                x: grid.padding_left + column * grid.cell_width,
                y: Double(view.bounds.height) - grid.padding_top - (4.5 + Double(row)) * grid.cell_height
            )
        }

        func click(_ cell: NSPoint, flags: NSEvent.ModifierFlags = []) throws {
            view.mouseDown(with: try mouse(.leftMouseDown, at: cell, flags: flags))
            view.mouseUp(with: try mouse(.leftMouseUp, at: cell, flags: flags))
        }

        func mouse(
            _ type: NSEvent.EventType, at cell: NSPoint, dx: Double = 0, flags: NSEvent.ModifierFlags = []
        ) throws -> NSEvent {
            try #require(NSEvent.mouseEvent(
                with: type, location: view.convert(NSPoint(x: cell.x + dx, y: cell.y), to: nil),
                modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil,
                eventNumber: 0, clickCount: 1, pressure: 1
            ))
        }

        /// Lets an open that was put off until after the click run.
        func settle() async {
            for _ in 0..<5 { await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } } }
        }
    }
}
