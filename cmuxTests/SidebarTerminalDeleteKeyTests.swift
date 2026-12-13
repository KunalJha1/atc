import AppKit
import Testing

#if canImport(cmux_DEV)
@testable import cmux_DEV
#elseif canImport(cmux)
@testable import cmux
#endif

@MainActor
@Suite struct SidebarTerminalDeleteKeyTests {
    private final class Closed { var ids: [UUID] = [] }

    private let terminal = UUID()
    private let closed = Closed()

    private func makeKey(isCurrent: Bool = true) -> SidebarTerminalDeleteKey {
        SidebarTerminalDeleteKey(isCurrent: { _, _ in isCurrent }, close: { [closed] in closed.ids.append($0) })
    }

    private func click(_ key: SidebarTerminalDeleteKey) {
        key.sidebarDidRun(method: "workspace.select", params: ["workspace_id": UUID().uuidString])
        key.sidebarDidRun(method: "surface.focus", params: ["surface_id": terminal.uuidString])
    }

    private func press(_ code: UInt16 = 51, _ flags: NSEvent.ModifierFlags = .command, repeats: Bool = false) -> NSEvent {
        NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0, context: nil,
            characters: "\u{7F}", charactersIgnoringModifiers: "\u{7F}", isARepeat: repeats, keyCode: code
        )!
    }

    private func settle() async {
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
    }

    @Test func closesTheClickedTerminalOnce() async {
        let key = makeKey()
        click(key)
        #expect(key.handle(press()))
        #expect(key.handle(press(repeats: true)), "holding the key must not reach the next terminal")
        #expect(!key.handle(press()), "a new press deletes the line again")
        await settle()
        #expect(closed.ids == [terminal])
    }

    @Test func typingFirstKeepsDeleteLine() async {
        let key = makeKey()
        click(key)
        #expect(!key.handle(press(0, [])))
        #expect(!key.handle(press()))
        await settle()
        #expect(closed.ids.isEmpty)
    }

    @Test(arguments: [NSEvent.ModifierFlags(), [.command, .shift], .option])
    func otherDeletesAreLeftAlone(flags: NSEvent.ModifierFlags) async {
        let key = makeKey()
        click(key)
        #expect(!key.handle(press(51, flags)))
        await settle()
        #expect(closed.ids.isEmpty)
    }

    @Test func anotherSidebarClickDropsIt() async {
        let key = makeKey()
        click(key)
        key.sidebarDidRun(method: "workspace.select", params: ["workspace_id": UUID().uuidString])
        #expect(!key.handle(press()))
        await settle()
        #expect(closed.ids.isEmpty)
    }

    @Test func movingToAnotherTerminalDropsIt() async {
        let key = makeKey(isCurrent: false)
        click(key)
        #expect(!key.handle(press()))
        await settle()
        #expect(closed.ids.isEmpty)
    }
}
