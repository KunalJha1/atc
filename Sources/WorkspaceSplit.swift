import AppKit
import CmuxSwiftRenderUI
import Observation
import SwiftUI

/// Workspaces shown side by side in one window, each with its own tabs and
/// splits. The split shows while any of its workspaces is selected; selecting
/// another workspace shows that one alone, and coming back restores the split.
@MainActor
@Observable
final class WorkspaceSplitModel {
    static let maximumCount = 4
    /// Stands in `columns` for the empty space waiting for a workspace.
    static let slot = UUID(uuidString: "00000000-0000-0000-0000-0000005107AA")!

    /// What is shown left to right: workspaces, and at most one `slot`. Empty
    /// when nothing is split.
    private(set) var columns: [UUID] = []
    /// The workspaces in `columns`.
    var ids: [UUID] { columns.filter { $0 != Self.slot } }
    /// Each column's share of the width.
    private(set) var fractions: [CGFloat] = []
    /// The width the split is shown at, for turning a drag into a share of it.
    @ObservationIgnored var width: CGFloat = 0

    func visibleIds(selected: UUID?) -> [UUID] {
        visibleColumns(selected: selected).filter { $0 != Self.slot }
    }

    func visibleColumns(selected: UUID?) -> [UUID] {
        guard let selected else { return [] }
        return columns.contains(selected) ? columns : [selected]
    }

    /// A column's number, from 1, or nil when nothing is split.
    func number(of id: UUID) -> Int? { columns.firstIndex(of: id).map { $0 + 1 } }

    /// Opens an empty space to the right of `neighbor`.
    func openSlot(rightOf neighbor: UUID) {
        columns.removeAll { $0 == Self.slot }
        add(Self.slot, rightOf: neighbor)
    }

    func remove(_ id: UUID) {
        guard columns.contains(id) else { return }
        set(columns.filter { $0 != id }, fractions: nil)
    }

    /// Shows `id` to the right of `neighbor`, or in the empty space if there is
    /// one, replacing any split `neighbor` is not part of.
    func add(_ id: UUID, rightOf neighbor: UUID) {
        guard id != neighbor else { return }
        var next = visibleColumns(selected: neighbor).filter { $0 != id }
        if let empty = next.firstIndex(of: Self.slot) {
            next[empty] = id
            set(next, fractions: next.count == columns.count ? fractions : nil)
            return
        }
        guard next.count < Self.maximumCount, let index = next.firstIndex(of: neighbor) else { return }
        next.insert(id, at: index + 1)
        set(next, fractions: nil)
    }

    func set(_ newIds: [UUID], fractions newFractions: [CGFloat]?) {
        let valid = newIds.count > 1 ? Array(newIds.prefix(Self.maximumCount)) : []
        columns = valid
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
        let kept = columns.filter { $0 == Self.slot || existing.contains($0) }
        if kept != columns { set(kept, fractions: nil) }
    }

    /// The workspace that takes over when `id` closes.
    func neighbor(of id: UUID) -> UUID? {
        let ids = ids
        guard ids.count > 1, let index = ids.firstIndex(of: id) else { return nil }
        return index > 0 ? ids[index - 1] : ids[index + 1]
    }

    /// Where a workspace sits across the width, from 0 to 1.
    func span(of id: UUID) -> ClosedRange<CGFloat>? {
        guard let index = columns.firstIndex(of: id) else { return nil }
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
    var visibleWorkspaceColumns: [UUID] { workspaceSplit.visibleColumns(selected: selectedTabId) }

    /// Opens an empty space beside `workspace` to drag another one into.
    func openSplitSlot(rightOf workspace: Workspace) {
        guard !workspace.isChiefHome else { return }
        workspaceSplit.openSlot(rightOf: workspace.id)
        selectWorkspace(workspace)
    }

    func showOnly(_ workspace: Workspace) {
        workspaceSplit.clear()
        selectWorkspace(workspace)
    }

    /// Takes `id` out of the split. The workspace stays open.
    func removeFromSplit(_ id: UUID) {
        if selectedTabId == id, let next = workspaceSplit.neighbor(of: id),
           let workspace = tabs.first(where: { $0.id == next }) {
            selectWorkspace(workspace)
        }
        workspaceSplit.remove(id)
    }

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

/// Gives each column its share of the width, its title bar above. Everything
/// else fills the area, as it would without a split.
struct WorkspaceSplitLayout: Layout {
    static let gutter: CGFloat = 5
    static let headerHeight: CGFloat = 28

    struct Header: LayoutValueKey { static let defaultValue = false }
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
                if subview[Header.self] {
                    frame.size.height = Self.headerHeight
                } else {
                    frame.origin.y += Self.headerHeight
                    frame.size.height = max(1, frame.height - Self.headerHeight)
                }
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
            guard let model, model.columns.indices.contains(index),
                  let position = model.span(of: model.columns[index])?.upperBound, position > 0 else { return }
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

// MARK: - Title bars and the empty space

extension Workspace {
    /// The name the sidebar shows: yours, or else the folder's. The title of an
    /// unnamed workspace is only whatever its terminal is running.
    var splitName: String {
        if let customTitle, !customTitle.isEmpty { return customTitle }
        let folder = (currentDirectory as NSString).standardizingPath
        guard folder != NSHomeDirectory() else {
            return String(localized: "splitWorkspace.home", defaultValue: "Home")
        }
        let name = (folder as NSString).lastPathComponent
        return name.isEmpty ? title : name
    }
}

/// A column's number, the same in its title bar and in the sidebar.
struct WorkspaceSplitNumber: View {
    let number: Int
    let isActive: Bool

    var body: some View {
        Text(verbatim: "\(number)")
            .font(.system(size: 11, weight: .bold).monospacedDigit())
            .foregroundStyle(isActive ? Color.white : Color.secondary)
            .frame(width: 18, height: 18)
            .background(RoundedRectangle(cornerRadius: 5).fill(isActive ? Color.accentColor : Color.gray.opacity(0.3)))
    }
}

/// The bar above each split workspace: its number, name and a close button.
struct WorkspaceSplitHeader: View {
    let number: Int
    let title: String
    let isActive: Bool
    let select: () -> Void
    let close: () -> Void

    var body: some View {
        HStack(spacing: 7) {
            WorkspaceSplitNumber(number: number, isActive: isActive)
            Text(title)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(isActive ? Color.primary : Color.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 4)
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 20, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(String(localized: "splitWorkspace.remove", defaultValue: "Take out of the split"))
        }
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(isActive ? Color.accentColor.opacity(0.22) : Color.gray.opacity(0.1))
        .contentShape(Rectangle())
        .onTapGesture(perform: select)
    }
}

/// Follows the workspace so a rename shows at once.
struct WorkspaceSplitWorkspaceHeader: View {
    @ObservedObject var workspace: Workspace
    let number: Int
    let isActive: Bool
    let select: () -> Void
    let close: () -> Void

    var body: some View {
        WorkspaceSplitHeader(
            number: number, title: workspace.splitName,
            isActive: isActive, select: select, close: close
        )
    }
}

/// The empty space: takes a workspace dragged from the sidebar, or a click.
struct WorkspaceSplitSlot: View {
    let manager: TabManager
    @State private var incoming: String?
    @State private var isOver = false

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: isOver ? "arrow.down.to.line" : "rectangle.split.2x1")
                .font(.system(size: 26, weight: .light))
            Text(message)
                .font(.system(size: 13, weight: .medium))
                .multilineTextAlignment(.center)
            if incoming == nil {
                Text(String(localized: "splitWorkspace.slot.click", defaultValue: "or click to choose one"))
                    .font(.system(size: 11))
            }
        }
        .foregroundStyle(isOver ? Color.accentColor : Color.secondary)
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.accentColor.opacity(isOver ? 0.14 : 0.001)))
        .overlay(
            RoundedRectangle(cornerRadius: 10).strokeBorder(
                incoming == nil ? Color.gray.opacity(0.4) : Color.accentColor,
                style: StrokeStyle(lineWidth: isOver ? 2.5 : 1.5, dash: isOver ? [] : [6, 5])
            )
        )
        .padding(12)
        .background(WorkspaceSplitDropArea(manager: manager) { incoming = $0; isOver = $1 })
    }

    private var message: String {
        guard let incoming else {
            return String(localized: "splitWorkspace.slot.hint", defaultValue: "Drag a workspace here from the sidebar")
        }
        return String(
            format: String(localized: "splitWorkspace.slot.drop", defaultValue: "Drop here to open %@"), incoming
        )
    }
}

/// Finds where the empty space is on screen, for the sidebar's drags and clicks.
struct WorkspaceSplitDropArea: NSViewRepresentable {
    let manager: TabManager
    /// The name of the workspace being dragged, and whether it is over the space.
    let onDrag: (String?, Bool) -> Void

    func makeNSView(context: Context) -> DropView { DropView() }

    func updateNSView(_ view: DropView, context: Context) {
        view.manager = manager
        view.onDrag = onDrag
    }

    static func dismantleNSView(_ view: DropView, coordinator: ()) { SidebarRowDropTargets.remove(view) }

    final class DropView: NSView, SidebarRowDropTarget {
        weak var manager: TabManager?
        var onDrag: (String?, Bool) -> Void = { _, _ in }

        override var mouseDownCanMoveWindow: Bool { false }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window == nil { SidebarRowDropTargets.remove(self) } else { SidebarRowDropTargets.add(self) }
        }

        private func workspace(for key: String) -> Workspace? {
            guard let manager, let id = UUID(uuidString: key), id != manager.selectedTabId else { return nil }
            return manager.tabs.first { $0.id == id && !$0.isChiefHome }
        }

        func sidebarRow(_ key: String, draggedTo point: NSPoint) -> Bool {
            guard let window, let workspace = workspace(for: key) else { return false }
            let isOver = bounds.contains(convert(window.convertPoint(fromScreen: point), from: nil))
            onDrag(workspace.splitName, isOver)
            return isOver
        }

        func sidebarRowDragEnded(_ key: String, accepted: Bool) {
            onDrag(nil, false)
            guard accepted, let manager, let workspace = workspace(for: key),
                  let neighbor = manager.selectedWorkspace else { return }
            manager.showSideBySide(workspace, rightOf: neighbor)
        }

        override func mouseDown(with event: NSEvent) {
            guard let manager, let neighbor = manager.selectedWorkspace else { return }
            let (menu, target) = WorkspaceSplitMenu.fillMenu(manager: manager, workspace: neighbor)
            // Menu items do not keep their target alive.
            withExtendedLifetime(target) { NSMenu.popUpContextMenu(menu, with: event, for: self) }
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

    /// What can go in the empty space beside `workspace`.
    static func fillMenu(manager: TabManager, workspace: Workspace) -> (NSMenu, WorkspaceSplitMenu) {
        let target = WorkspaceSplitMenu(manager: manager, workspace: workspace)
        return (target.makeMenu(fillsSlot: true), target)
    }

    private func makeMenu(fillsSlot: Bool = false) -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        guard let manager, let workspace else { return menu }
        let visible = manager.workspaceSplit.visibleIds(selected: workspace.id)
        let hasRoom = visible.count < WorkspaceSplitModel.maximumCount

        if !fillsSlot {
            add(to: menu, String(localized: "splitWorkspace.slot", defaultValue: "Empty Space to Drag Into"), #selector(openSlot), enabled: hasRoom)
            menu.addItem(.separator())
        }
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
        let recent = RecentFolders.saved().filter { !openFolders.contains($0) }.prefix(10)
        if !recent.isEmpty {
            menu.addItem(.separator())
            menu.addItem(.sectionHeader(title: String(localized: "splitWorkspace.recent", defaultValue: "Recent Folders")))
            for folder in recent {
                let item = add(to: menu, URL(fileURLWithPath: folder).lastPathComponent, #selector(openFolder(_:)), enabled: hasRoom)
                item.representedObject = folder
                item.toolTip = (folder as NSString).abbreviatingWithTildeInPath
            }
        }
        if visible.count > 1, !fillsSlot {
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

    @objc private func openSlot() {
        guard let manager, let workspace else { return }
        manager.openSplitSlot(rightOf: workspace)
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
        manager.showOnly(workspace)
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
