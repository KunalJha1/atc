import AppKit
import Bonsplit
import Foundation

/// Resolves the provider mark for a local terminal tab from the same agent
/// definitions used by process and hook detection.
struct TerminalTabAgentIconResolver {
    func assetName(forStatusKey statusKey: String) -> String? {
        let normalized = statusKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return nil }
        return CmuxTaskManagerCodingAgentDefinition.builtIns.first { definition in
            definition.id == normalized
                || definition.launchKinds.contains(normalized)
                || definition.directBasenames.contains(normalized)
        }?.assetName
    }
}

/// Claude's mark as a picture. The tab bar drains the color from asset icons in
/// unfocused panes but leaves pictures alone, so this one stays orange.
@MainActor
enum ClaudeTabIcon {
    static let assetName = "AgentIcons/Claude"

    static let imageData: Data? = {
        guard let image = NSImage(named: assetName),
              let bitmap = NSBitmapImageRep(
                  bitmapDataPlanes: nil, pixelsWide: 64, pixelsHigh: 64, bitsPerSample: 8, samplesPerPixel: 4,
                  hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
              ) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        // The tab bar draws pictures a little larger than asset icons.
        image.draw(in: NSRect(x: 4, y: 4, width: 56, height: 56))
        return bitmap.representation(using: .png, properties: [:])
    }()

    /// Claude Code titles its terminal with one of these, idle then busy. It is
    /// the only sign of Claude in a tab attached to a session that runs elsewhere.
    static func marks(title: String) -> Bool {
        title.first.map { "✳⠂⠐".contains($0) } ?? false
    }
}

extension Workspace {
    /// Returns the current provider mark for one terminal panel, if known.
    func terminalTabAgentIconAsset(forPanelId panelId: UUID) -> String? {
        let resolver = TerminalTabAgentIconResolver()
        let statusKeys = agentPIDKeysByPanelId[panelId, default: []]
            .map(agentStatusKey(forAgentPIDKey:))
            .sorted()
        if let asset = statusKeys.compactMap(resolver.assetName(forStatusKey:)).first {
            return asset
        }
        if claudeTitledPanelIds.contains(panelId) { return ClaudeTabIcon.assetName }
        // A restored snapshot outlives its agent (completed sessions stay for
        // history), so it only names the tab while that agent is running.
        guard let restored = restoredAgentSnapshotsByPanelId[panelId],
              restoredAgentIsRunning(panelId: panelId) else { return nil }
        return restored.registration?.iconAssetName ?? resolver.assetName(forStatusKey: restored.kind.rawValue)
    }

    private func restoredAgentIsRunning(panelId: UUID) -> Bool {
        switch restoredAgentResumeStatesByPanelId[panelId] {
        case .autoResumeCommandRunning, .observedAgentCommandRunning:
            return true
        case .manualResumeAvailable, .awaitingAutoResumeCommand, .completedAgentExit, nil:
            return false
        }
    }

    /// Reconciles a terminal tab's provider mark after agent lifecycle state changes.
    func syncTerminalTabAgentIconAsset(forPanelId panelId: UUID) {
        guard panels[panelId] is TerminalPanel,
              let tabID = surfaceIdFromPanelId(panelId),
              let tab = bonsplitController.tab(tabID) else { return }
        let asset = terminalTabAgentIconAsset(forPanelId: panelId)
        let picture = asset == ClaudeTabIcon.assetName ? ClaudeTabIcon.imageData : nil
        guard tab.iconAsset != asset || tab.iconImageData != picture else { return }
        bonsplitController.updateTab(tabID, iconImageData: .some(picture), iconAsset: .some(asset))
    }

    /// Notes whether the title a terminal just set is one of Claude's.
    func noteClaudeTitle(_ title: String, panelId: UUID) {
        let isClaude = ClaudeTabIcon.marks(title: title)
        guard isClaude != claudeTitledPanelIds.contains(panelId) else { return }
        if isClaude { claudeTitledPanelIds.insert(panelId) } else { claudeTitledPanelIds.remove(panelId) }
        syncTerminalTabAgentIconAsset(forPanelId: panelId)
    }
}
