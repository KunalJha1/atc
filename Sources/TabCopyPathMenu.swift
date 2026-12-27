import AppKit
import Bonsplit

/// Adds "Copy Path" to the right-click menu of a tab that shows a file.
///
/// Bonsplit builds the menu and has no slot for host items. It asks the host for
/// move destinations while building, so the host calls ``prepare(for:)`` there
/// and the item goes in, above Copy IDs, when that menu starts tracking.
@MainActor
final class TabCopyPathMenu: NSObject {
    static let shared = TabCopyPathMenu()

    private var path: String?
    private var observer: (any NSObjectProtocol)?

    /// Notes the tab whose menu is about to open. Tabs without a file add nothing.
    func prepare(for panel: (any Panel)?) {
        path = (panel as? any FileContentChangeObservingPanel)?.filePath
        guard path != nil, observer == nil else { return }
        observer = NotificationCenter.default.addObserver(
            forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil
        ) { notification in
            nonisolated(unsafe) let menu = notification.object as? NSMenu
            // NSMenu tracking notifications are delivered on the main thread.
            MainActor.assumeIsolated {
                guard let menu else { return }
                TabCopyPathMenu.shared.addItem(to: menu)
            }
        }
    }

    private func addItem(to menu: NSMenu) {
        guard let path, let index = menu.items.firstIndex(where: {
            $0.representedObject as? String == TabContextAction.copyIdentifiers.rawValue
        }) else { return }
        self.path = nil
        let item = NSMenuItem(
            title: String(localized: "fileExplorer.contextMenu.copyPath", defaultValue: "Copy Path"),
            action: #selector(copyPath(_:)),
            keyEquivalent: ""
        )
        item.target = self
        item.representedObject = path
        menu.insertItem(item, at: index)
    }

    @objc private func copyPath(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        WorkspaceSurfaceIdentifierClipboardText.copy(path)
    }
}
