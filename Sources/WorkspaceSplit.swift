import AppKit
import Observation
import SwiftUI

/// Workspaces shown side by side in one window, each with its own tabs and
/// splits. The split shows while any of its workspaces is selected; selecting
/// another workspace shows that one alone, and coming back restores the split.
@MainActor
@Observable
final class WorkspaceSplitModel {
    static let maximumCount = 4
    /// Left to right. Empty when nothing is split.
    private(set) var ids: [UUID] = []
    /// Each workspace's share of the width, in the order of `ids`.
    private(set) var fractions: [CGFloat] = []
    /// The width the split is shown at, for turning a drag into a share of it.
    @ObservationIgnored var width: CGFloat = 0

    func visibleIds(selected: UUID?) -> [UUID] {
        guard let selected else { return [] }
        return ids.contains(selected) ? ids : [selected]
    }

    /// Shows `id` to the right of `neighbor`, replacing any split `neighbor` is not part of.
    func add(_ id: UUID, rightOf neighbor: UUID) {
        guard id != neighbor else { return }
        var next = visibleIds(selected: neighbor).filter { $0 != id }
        guard next.count < Self.maximumCount, let index = next.firstIndex(of: neighbor) else { return }
        next.insert(id, at: index + 1)
        set(next, fractions: nil)
    }

    func set(_ newIds: [UUID], fractions newFractions: [CGFloat]?) {
        let valid = newIds.count > 1 ? Array(newIds.prefix(Self.maximumCount)) : []
        ids = valid
        if let newFractions, newFractions.count == valid.count,
           newFractions.allSatisfy({ $0 > 0.02 && $0.isFinite }) {
            let total = newFractions.reduce(0, +)
            fractions = newFractions.map { $0 / total }
        } else {
            fractions = valid.map { _ in 1 / CGFloat(valid.count) }
        }
    }

    func clear() { set([], fractions: nil) }

    func prune(existing: Set<UUID>) {
        let kept = ids.filter(existing.contains)
        if kept != ids { set(kept, fractions: nil) }
    }

    /// The workspace that takes over when `id` closes.
    func neighbor(of id: UUID) -> UUID? {
        guard let index = ids.firstIndex(of: id) else { return nil }
        return index > 0 ? ids[index - 1] : ids[index + 1]
    }

    /// Where a workspace sits across the width, from 0 to 1.
    func span(of id: UUID) -> ClosedRange<CGFloat>? {
        guard let index = ids.firstIndex(of: id) else { return nil }
        let start = fractions[..<index].reduce(0, +)
        return start...(start + fractions[index])
    }

    /// Moves the divider after `index` to `position`, from 0 to 1.
    func moveDivider(after index: Int, to position: CGFloat) {
        guard fractions.indices.contains(index + 1) else { return }
        let start = fractions[..<index].reduce(0, +)
        let pair = fractions[index] + fractions[index + 1]
        let smallest = min(0.12, pair / 2)
        fractions[index] = min(max(position - start, smallest), pair - smallest)
        fractions[index + 1] = pair - fractions[index]
    }
}

extension TabManager {
    var visibleWorkspaceIds: [UUID] { workspaceSplit.visibleIds(selected: selectedTabId) }

    /// Shows `workspace` to the right of `neighbor` and selects it.
    func showSideBySide(_ workspace: Workspace, rightOf neighbor: Workspace) {
        workspaceSplit.add(workspace.id, rightOf: neighbor.id)
        workspace.admitStartupRestoresAwaitingFirstVisit()
        selectWorkspace(workspace)
    }

    /// Opens `folder` as a workspace to the right of `neighbor`.
    func openSideBySide(folder: String?, rightOf neighbor: Workspace) {
        let workspace = addWorkspace(workingDirectory: folder, select: false, autoWelcomeIfNeeded: false)
        showSideBySide(workspace, rightOf: neighbor)
    }
}

// MARK: - Layout

/// Gives each split workspace its share of the width. Everything else fills
/// the area, as it would without a split.
struct WorkspaceSplitLayout: Layout {
    static let gutter: CGFloat = 5

    struct Span: LayoutValueKey { static let defaultValue: ClosedRange<CGFloat>? = nil }
    /// A divider's position across the width.
    struct Divider: LayoutValueKey { static let defaultValue: CGFloat? = nil }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for subview in subviews {
            var frame = bounds
            if let position = subview[Divider.self] {
                frame.origin.x += (position * bounds.width).rounded() - (Self.gutter / 2).rounded(.down)
                frame.size.width = Self.gutter
            } else if let span = subview[Span.self] {
                let half = (Self.gutter / 2).rounded(.down)
                let left = (span.lowerBound * bounds.width).rounded()
                let right = (span.upperBound * bounds.width).rounded()
                let start = span.lowerBound > 0.001 ? left - half + Self.gutter : 0
                let end = span.upperBound < 0.999 ? right - half : bounds.width
                frame.origin.x += start
                frame.size.width = max(1, end - start)
            }
            subview.place(at: frame.origin, proposal: ProposedViewSize(frame.size))
        }
    }
}

/// The line between two workspaces. AppKit tracks the drag, so it also works on
/// the press that brings the window forward.
struct WorkspaceSplitDivider: NSViewRepresentable {
    let model: WorkspaceSplitModel
    let index: Int

    func makeNSView(context: Context) -> DividerView { DividerView() }

    func updateNSView(_ view: DividerView, context: Context) {
        view.model = model
        view.index = index
    }

    final class DividerView: NSView {
        weak var model: WorkspaceSplitModel?
        var index = 0
        private var dragOrigin: (pointer: CGFloat, divider: CGFloat, total: CGFloat)?

        override var mouseDownCanMoveWindow: Bool { false }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }

        override func draw(_ dirtyRect: NSRect) {
            NSColor.separatorColor.setFill()
            NSRect(x: (bounds.width / 2).rounded(.down), y: 0, width: 1, height: bounds.height).fill()
        }

        override func mouseDown(with event: NSEvent) {
            guard let model, model.ids.indices.contains(index),
                  let position = model.span(of: model.ids[index])?.upperBound, position > 0 else { return }
            guard model.width > 0 else { return }
            dragOrigin = (event.locationInWindow.x, position, model.width)
        }

        override func mouseDragged(with event: NSEvent) {
            guard let dragOrigin else { return }
            let moved = (event.locationInWindow.x - dragOrigin.pointer) / dragOrigin.total
            model?.moveDivider(after: index, to: dragOrigin.divider + moved)
        }

        override func mouseUp(with event: NSEvent) { dragOrigin = nil }
    }
}

/// Selects a visible but inactive workspace on a press anywhere inside it. The
/// press still reaches what was pressed, so one click focuses that terminal.
struct WorkspaceSplitActivator: NSViewRepresentable {
    let isEnabled: Bool
    let activate: () -> Void

    func makeNSView(context: Context) -> ActivatorView { ActivatorView() }

    func updateNSView(_ view: ActivatorView, context: Context) {
        view.activate = activate
        view.isEnabled = isEnabled
    }

    static func dismantleNSView(_ view: ActivatorView, coordinator: ()) { view.isEnabled = false }

    final class ActivatorView: NSView {
        var activate: () -> Void = {}
        private var monitor: Any?
        var isEnabled = false {
            didSet {
                guard isEnabled != oldValue else { return }
                if isEnabled {
                    monitor = NSEvent.addLocalMonitorForEvents(
                        matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
                    ) { [weak self] event in
                        MainActor.assumeIsolated { self?.handle(event) }
                        return event
                    }
                } else if let monitor {
                    NSEvent.removeMonitor(monitor)
                    self.monitor = nil
                }
            }
        }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        private func handle(_ event: NSEvent) {
            guard isEnabled, let window, event.window === window,
                  bounds.contains(convert(event.locationInWindow, from: nil)),
                  AppDelegate.shared?.isCommandPaletteVisible(for: window) != true else { return }
            activate()
        }
    }
}

// MARK: - Menu

/// The terminal's "Split Workspace" submenu.
@MainActor
final class WorkspaceSplitMenu: NSObject {
    private weak var manager: TabManager?
    private weak var workspace: Workspace?

    init(manager: TabManager, workspace: Workspace) {
        self.manager = manager
        self.workspace = workspace
    }

    /// Nil where workspaces cannot be split.
    static func item(for workspaceId: UUID?) -> NSMenuItem? {
        guard let workspaceId,
              let manager = AppDelegate.shared?.tabManagerFor(tabId: workspaceId),
              let workspace = manager.tabs.first(where: { $0.id == workspaceId }),
              !workspace.isChiefHome else { return nil }
        let item = NSMenuItem(
            title: String(localized: "terminalContextMenu.splitWorkspace", defaultValue: "Split Workspace"),
            action: nil, keyEquivalent: ""
        )
        item.image = NSImage(systemSymbolName: "rectangle.split.2x1", accessibilityDescription: nil)
        let target = WorkspaceSplitMenu(manager: manager, workspace: workspace)
        item.submenu = target.makeMenu()
        // Menu items do not keep their target alive.
        item.representedObject = target
        return item
    }

    private func makeMenu() -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        guard let manager, let workspace else { return menu }
        let visible = manager.workspaceSplit.visibleIds(selected: workspace.id)
        let hasRoom = visible.count < WorkspaceSplitModel.maximumCount

        add(to: menu, String(localized: "splitWorkspace.new", defaultValue: "New Workspace Here"), #selector(newHere), enabled: hasRoom)
        add(to: menu, String(localized: "splitWorkspace.choose", defaultValue: "Choose Folder…"), #selector(chooseFolder), enabled: hasRoom)

        let others = manager.tabs.filter { !visible.contains($0.id) && !$0.isChiefHome }
        if !others.isEmpty {
            menu.addItem(.separator())
            menu.addItem(.sectionHeader(title: String(localized: "splitWorkspace.open", defaultValue: "Open Workspaces")))
            for other in others.prefix(20) {
                let item = add(to: menu, other.title, #selector(showExisting(_:)), enabled: hasRoom)
                item.representedObject = other.id
                item.toolTip = other.folder ?? other.currentDirectory
            }
        }
        let openFolders = Set(manager.tabs.compactMap(\.folder))
        let recent = Self.recentFolders().filter { !openFolders.contains($0) }.prefix(10)
        if !recent.isEmpty {
            menu.addItem(.separator())
            menu.addItem(.sectionHeader(title: String(localized: "splitWorkspace.recent", defaultValue: "Recent Folders")))
            for folder in recent {
                let item = add(to: menu, URL(fileURLWithPath: folder).lastPathComponent, #selector(openFolder(_:)), enabled: hasRoom)
                item.representedObject = folder
                item.toolTip = (folder as NSString).abbreviatingWithTildeInPath
            }
        }
        if visible.count > 1 {
            menu.addItem(.separator())
            add(to: menu, String(localized: "splitWorkspace.only", defaultValue: "Show Only This Workspace"), #selector(showOnlyThis), enabled: true)
        }
        return menu
    }

    @discardableResult
    private func add(to menu: NSMenu, _ title: String, _ action: Selector, enabled: Bool) -> NSMenuItem {
        let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
        item.target = self
        item.isEnabled = enabled
        return item
    }

    /// The list `atc-recent` keeps, newest first.
    private static func recentFolders() -> [String] {
        let list = NSHomeDirectory() + "/.local/share/atc-recent/dirs"
        guard let text = try? String(contentsOfFile: list, encoding: .utf8) else { return [] }
        var isDirectory: ObjCBool = false
        return text.split(separator: "\n").map(String.init).filter {
            FileManager.default.fileExists(atPath: $0, isDirectory: &isDirectory) && isDirectory.boolValue
        }
    }

    @objc private func newHere() {
        guard let manager, let workspace else { return }
        manager.openSideBySide(folder: workspace.folder ?? workspace.currentDirectory, rightOf: workspace)
    }

    @objc private func openFolder(_ sender: NSMenuItem) {
        guard let manager, let workspace, let folder = sender.representedObject as? String else { return }
        manager.openSideBySide(folder: folder, rightOf: workspace)
    }

    @objc private func showExisting(_ sender: NSMenuItem) {
        guard let manager, let workspace, let id = sender.representedObject as? UUID,
              let other = manager.tabs.first(where: { $0.id == id }) else { return }
        manager.showSideBySide(other, rightOf: workspace)
    }

    @objc private func showOnlyThis() {
        guard let manager, let workspace else { return }
        manager.workspaceSplit.clear()
        manager.selectWorkspace(workspace)
    }

    @objc private func chooseFolder() {
        guard let manager, let workspace else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.directoryURL = URL(fileURLWithPath: workspace.folder ?? workspace.currentDirectory)
        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }
            manager.openSideBySide(folder: url.path, rightOf: workspace)
        }
    }
}
