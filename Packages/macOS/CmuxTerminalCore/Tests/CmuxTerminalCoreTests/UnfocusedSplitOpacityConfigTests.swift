import CmuxTerminalCore
import Testing

@Suite
struct UnfocusedSplitOpacityConfigTests {
    @Test func unfocusedSplitsAreNotDimmedByDefault() {
        let config = GhosttyConfig()

        #expect(config.unfocusedSplitOverlayOpacity == 0)
    }

    @Test func explicitOpacityStillDims() {
        var config = GhosttyConfig()

        config.parse("unfocused-split-opacity = 0.75")

        #expect(config.unfocusedSplitOverlayOpacity == 0.25)
    }
}
