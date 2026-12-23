import Testing
@testable import CmuxSidebarGit

@Suite struct GitRefreshThrottleTests {
    @Test func firstEventRefreshesAtOnce() {
        var throttle = GitRefreshThrottle<String>(minimumGap: 1)
        #expect(throttle.delay(for: "a", now: 100) == 0)
    }

    @Test func eventsInsideTheGapShareOneTrailingRefresh() {
        var throttle = GitRefreshThrottle<String>(minimumGap: 1)
        #expect(throttle.delay(for: "a", now: 100) == 0)
        // Every event before 101 waits for 101, never later.
        #expect(throttle.delay(for: "a", now: 100.25) == 0.75)
        #expect(throttle.delay(for: "a", now: 100.5) == 0.5)
        #expect(throttle.delay(for: "a", now: 100.75) == 0.25)
        // After the trailing refresh, the next one waits a full gap.
        #expect(throttle.delay(for: "a", now: 101.5) == 0.5)
    }

    @Test func aQuietGapRefreshesAtOnceAgain() {
        var throttle = GitRefreshThrottle<String>(minimumGap: 1)
        _ = throttle.delay(for: "a", now: 100)
        #expect(throttle.delay(for: "a", now: 101) == 0)
        #expect(throttle.delay(for: "a", now: 105) == 0)
    }

    @Test func panesAreThrottledSeparately() {
        var throttle = GitRefreshThrottle<String>(minimumGap: 1)
        _ = throttle.delay(for: "a", now: 100)
        #expect(throttle.delay(for: "b", now: 100.5) == 0)
        #expect(throttle.delay(for: "a", now: 100.5) == 0.5)
    }

    @Test func forgottenPaneStartsFresh() {
        var throttle = GitRefreshThrottle<String>(minimumGap: 1)
        _ = throttle.delay(for: "a", now: 100)
        throttle.forget("a")
        #expect(throttle.delay(for: "a", now: 100.5) == 0)
    }
}
