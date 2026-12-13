import AppKit

/// Cmd+Delete closes the terminal you just clicked in the sidebar.
///
/// The click also puts the cursor in that terminal, where Cmd+Delete deletes the
/// line you are typing. So it means "close" only until the next key or click.
@MainActor
final class SidebarTerminalDeleteKey {
    static let shared = SidebarTerminalDeleteKey(isCurrent: isCurrent, close: close)

    private let isCurrent: (UUID, NSWindow?) -> Bool
    private let close: (UUID) -> Void
    private var clicked: UUID?
    /// The press that closed a terminal is still held. Its repeats would
    /// otherwise delete text in the terminal that is focused next.
    private var isHeld = false
    private var monitor: Any?

    init(isCurrent: @escaping (UUID, NSWindow?) -> Bool, close: @escaping (UUID) -> Void) {
        self.isCurrent = isCurrent
        self.close = close
    }

    /// Follows what the sidebar was asked to do: going to a terminal picks it,
    /// and anything else drops the one picked before.
    func sidebarDidRun(method: String, params: [String: String]) {
        clicked = method == "surface.focus" ? params["surface_id"].flatMap(UUID.init(uuidString:)) : nil
        guard clicked != nil, monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(
            matching: [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
        ) { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) == true } ? nil : event
        }
    }

    /// Whether this used up the event.
    func handle(_ event: NSEvent) -> Bool {
        let isCommandDelete = event.type == .keyDown && event.keyCode == 51
            && event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command
        if isHeld, isCommandDelete, event.isARepeat { return true }
        isHeld = false
        guard let id = clicked else {
            stop()
            return false
        }
        clicked = nil
        guard isCommandDelete, !event.isARepeat, isCurrent(id, event.window ?? NSApp.keyWindow) else {
            stop()
            return false
        }
        isHeld = true
        // Closing can ask first, which must not hold up this key press.
        DispatchQueue.main.async { [close] in close(id) }
        return true
    }

    private func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    /// A shortcut can have moved on to another terminal since the click.
    private static func isCurrent(_ id: UUID, in window: NSWindow?) -> Bool {
        guard let window, window.attachedSheet == nil, !(window.firstResponder is NSTextView),
              let app = AppDelegate.shared, let found = app.locateSurface(surfaceId: id) else { return false }
        return app.mainWindowContext(for: found.tabManager)?.window === window
            && found.tabManager.selectedWorkspace?.id == found.workspaceId
            && found.tabManager.selectedWorkspace?.focusedPanelId == id
    }

    /// Closes it as Cmd+W would, including the question when something is running.
    private static func close(_ id: UUID) {
        guard let found = AppDelegate.shared?.locateSurface(surfaceId: id) else { return }
        found.tabManager.closePanelWithConfirmation(tabId: found.workspaceId, surfaceId: id)
    }
}
