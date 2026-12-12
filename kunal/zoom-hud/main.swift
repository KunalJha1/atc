// CmuxZoomHUD: shows a fading "110%" badge in the bottom-right of the cmux
// window whenever you zoom the terminal with ⌘= / ⌘- / ⌘0 (or ⌘⌃ variants).
import AppKit
import ApplicationServices

let cmuxBundleID = "com.cmuxterm.app"

func baseFontSize() -> Double {
    let path = NSString(string: "~/.config/ghostty/config").expandingTildeInPath
    if let text = try? String(contentsOfFile: path, encoding: .utf8) {
        for line in text.split(separator: "\n") {
            let parts = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            if parts.count == 2, parts[0] == "font-size", let v = Double(parts[1]) { return v }
        }
    }
    return 13 // Ghostty default on macOS
}

final class HUD {
    let panel: NSPanel
    let label = NSTextField(labelWithString: "100%")
    var hideWork: DispatchWorkItem?

    init() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 92, height: 40),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.level = .statusBar
        panel.ignoresMouseEvents = true
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]

        let blur = NSVisualEffectView(frame: panel.contentView!.bounds)
        blur.material = .hudWindow
        blur.state = .active
        blur.blendingMode = .behindWindow
        blur.wantsLayer = true
        blur.layer?.cornerRadius = 10
        blur.layer?.masksToBounds = true
        blur.autoresizingMask = [.width, .height]

        label.font = .monospacedDigitSystemFont(ofSize: 17, weight: .semibold)
        label.textColor = .labelColor
        label.alignment = .center
        label.frame = NSRect(x: 0, y: 9, width: 92, height: 22)
        label.autoresizingMask = [.width]
        blur.addSubview(label)
        panel.contentView = blur
    }

    func show(_ text: String, near frame: NSRect) {
        label.stringValue = text
        let size = panel.frame.size
        panel.setFrameOrigin(NSPoint(x: frame.maxX - size.width - 18, y: frame.minY + 18))
        hideWork?.cancel()
        panel.alphaValue = 1
        panel.orderFrontRegardless()
        let work = DispatchWorkItem { [weak self] in
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.35
                self?.panel.animator().alphaValue = 0
            }, completionHandler: { self?.panel.orderOut(nil) })
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.1, execute: work)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    let hud = HUD()
    var base = baseFontSize()
    var size = baseFontSize()
    var monitor: Any?

    func applicationDidFinishLaunching(_ n: Notification) {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)

        monitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] e in self?.handle(e) }

        // cmux relaunch resets zoom
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification,
                                                          object: nil, queue: .main) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            if app?.bundleIdentifier == cmuxBundleID, let s = self {
                s.base = baseFontSize(); s.size = s.base
            }
        }
    }

    func handle(_ e: NSEvent) {
        guard let front = NSWorkspace.shared.frontmostApplication,
              front.bundleIdentifier == cmuxBundleID else { return }
        let mods = e.modifierFlags.intersection([.command, .option, .control, .shift])
        guard mods.contains(.command), !mods.contains(.option) else { return }
        switch e.keyCode {
        case 24: size += 1                 // = / +
        case 27: size = max(1, size - 1)   // -
        case 29: base = baseFontSize(); size = base // 0
        default: return
        }
        let pct = Int((size / base * 100).rounded())
        DispatchQueue.main.async { self.hud.show("\(pct)%", near: self.cmuxWindowFrame(pid: front.processIdentifier)) }
    }

    // Frontmost cmux window in Cocoa coordinates; falls back to the main screen.
    func cmuxWindowFrame(pid: pid_t) -> NSRect {
        let fallback = NSScreen.main?.visibleFrame ?? .zero
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
              let primary = NSScreen.screens.first else { return fallback }
        for w in list {
            guard (w[kCGWindowOwnerPID as String] as? pid_t) == pid,
                  (w[kCGWindowLayer as String] as? Int) == 0,
                  let b = w[kCGWindowBounds as String] as? [String: CGFloat],
                  let x = b["X"], let y = b["Y"], let width = b["Width"], let height = b["Height"],
                  width > 200, height > 150 else { continue }
            return NSRect(x: x, y: primary.frame.height - y - height, width: width, height: height)
        }
        return fallback
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
