import AppKit

/// Somewhere outside the sidebar that takes a row dragged out of it.
///
/// Sidebar rows move with a SwiftUI gesture, not a system drag, so a target
/// registers itself here instead of registering pasteboard types.
@MainActor
public protocol SidebarRowDropTarget: AnyObject {
    /// `key` is the row's item key; `point` is the pointer in screen coordinates.
    /// Returns whether the pointer is over this target and it would take the row.
    func sidebarRow(_ key: String, draggedTo point: NSPoint) -> Bool
    /// The drag is over. `accepted` says whether to take the row now.
    func sidebarRowDragEnded(_ key: String, accepted: Bool)
}

/// The targets on screen now.
@MainActor
public enum SidebarRowDropTargets {
    private static let targets = NSHashTable<AnyObject>.weakObjects()

    public static func add(_ target: any SidebarRowDropTarget) { targets.add(target) }
    public static func remove(_ target: any SidebarRowDropTarget) { targets.remove(target) }

    private static var all: [any SidebarRowDropTarget] {
        targets.allObjects.compactMap { $0 as? any SidebarRowDropTarget }
    }

    /// Whether the pointer is over a target that would take the row.
    static func drag(_ key: String) -> Bool {
        let point = NSEvent.mouseLocation
        // Every target hears about the drag, so each can show where to drop.
        return all.map { $0.sidebarRow(key, draggedTo: point) }.contains(true)
    }

    /// Ends the drag, and returns whether a target took the row.
    static func drop(_ key: String) -> Bool {
        let point = NSEvent.mouseLocation
        var taken = false
        for target in all {
            let accepted = !taken && target.sidebarRow(key, draggedTo: point)
            target.sidebarRowDragEnded(key, accepted: accepted)
            taken = taken || accepted
        }
        return taken
    }

    static func cancel(_ key: String) {
        for target in all { target.sidebarRowDragEnded(key, accepted: false) }
    }
}
