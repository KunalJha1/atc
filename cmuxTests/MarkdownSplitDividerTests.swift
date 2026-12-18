import AppKit
import CmuxSettings
import Testing

#if canImport(cmux_DEV)
@testable import cmux_DEV
#elseif canImport(cmux)
@testable import cmux
#endif

/// The line between a terminal and a Markdown page can be grabbed from either side.
@MainActor
@Suite(.serialized, .timeLimit(.minutes(1)))
struct MarkdownSplitDividerTests {
    @Test func dividerIsGrabbedFromBothSides() async throws {
        try await AppContextSerialGate.withExclusiveAppContext {
            let app = try #require(AppDelegate.shared)
            let file = URL(fileURLWithPath: "/private/tmp/atc-divider-\(UUID().uuidString.prefix(8)).md")
            try "# The plan\n\nSome text\n".write(to: file, atomically: true, encoding: .utf8)
            defer { try? FileManager.default.removeItem(at: file) }

            let windowID = app.createMainWindow()
            let window = try #require(app.mainWindow(for: windowID))
            defer { window.close() }
            window.setContentSize(NSSize(width: 1200, height: 800))
            window.makeKeyAndOrderFront(nil)
            let workspace = try #require(app.tabManagerFor(windowId: windowID)?.selectedWorkspace)
            let terminal = try #require(workspace.focusedPanelId)
            let panel = try #require(workspace.openOrFocusMarkdownSplit(from: terminal, filePath: file.path))

            let content = try #require(window.contentView)
            var divider: PortalSplitDividerRegion?
            for _ in 0..<100 {
                try await Task.sleep(for: .milliseconds(50))
                content.layoutSubtreeIfNeeded()
                divider = PortalSplitDividerRegion.collect(in: content).regions
                    .first { $0.isVertical && $0.rectInWindow.minX > 300 }
                if divider != nil, panel.rendererSession.webView?.window === window { break }
            }
            let line = try #require(divider)
            let splitView = try #require(line.splitView)
            try await Task.sleep(for: .milliseconds(500))

            let root = try #require(content.superview)
            for offset in stride(from: -7.0, through: 7.0, by: 1) {
                let point = NSPoint(x: line.rectInWindow.midX + offset, y: line.rectInWindow.midY)
                let event = try #require(NSEvent.mouseEvent(
                    with: .leftMouseDown, location: point, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, eventNumber: 0, clickCount: 1, pressure: 1
                ))
                NSApp.postEvent(event, atStart: true)
                _ = NSApp.nextEvent(matching: .leftMouseDown, until: .distantPast, inMode: .default, dequeue: true)
                let hit = root.hitTest(root.convert(point, from: nil))
                #expect(hit === splitView, "at \(offset): \(hit.map { String(describing: type(of: $0)) } ?? "nothing")")
            }

            // WebKit picks the pointer's shape anywhere over its own view, so
            // the page must end before the part that shows the resize pointer.
            let webView = try #require(panel.rendererSession.webView)
            let page = webView.convert(webView.bounds, to: nil)
            #expect(page.minX >= line.hitRectInWindow.maxX, "page \(page) line \(line.hitRectInWindow)")

            // A press, a drag and a release, as the window gets them.
            for offset in [-6.0, 0, 6] {
                let start = splitView.arrangedSubviews[0].frame.width
                let x = splitView.convert(NSPoint(x: splitView.arrangedSubviews[0].frame.maxX, y: 0), to: nil).x + offset
                let y = line.rectInWindow.midY
                let moves: [(NSEvent.EventType, Double)] = [
                    (.leftMouseDown, 0), (.leftMouseDragged, -20), (.leftMouseDragged, -60), (.leftMouseUp, -60),
                ]
                let events = try moves.map { type, dx in
                    try #require(NSEvent.mouseEvent(
                        with: type, location: NSPoint(x: x + dx, y: y), modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                        context: nil, eventNumber: 0, clickCount: 1, pressure: 1
                    ))
                }
                for event in events.dropFirst().reversed() { NSApp.postEvent(event, atStart: true) }
                let probe = DividerTrackingEventProbe()
                try probe.dispatch(events[0], release: events[3], splitView: splitView, window: window)
                #expect(probe.nativeTrackingCount == 1)
                try await Task.sleep(for: .milliseconds(300))
                let moved = splitView.arrangedSubviews[0].frame.width - start
                #expect(abs(moved + 60) < 12, "from \(offset) it moved \(moved)")
            }
        }
    }
}
