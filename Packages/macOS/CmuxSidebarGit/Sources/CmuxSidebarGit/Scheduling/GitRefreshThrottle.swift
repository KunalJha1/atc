import Foundation

/// Spaces filesystem-event refreshes of one pane at least `minimumGap` apart.
///
/// Agents write files constantly, and each event used to start a git refresh
/// at once. The first event after a quiet gap still refreshes immediately.
/// Later events wait for the end of the gap, and every event inside it shares
/// that one trailing refresh, so the final state is always shown.
struct GitRefreshThrottle<Key: Hashable> {
    let minimumGap: TimeInterval
    private var refreshTimeByKey: [Key: TimeInterval] = [:]

    init(minimumGap: TimeInterval) {
        self.minimumGap = minimumGap
    }

    /// The delay, from `now`, at which to refresh `key` for an event seen now.
    /// `now` is any monotonic time in seconds.
    mutating func delay(for key: Key, now: TimeInterval) -> TimeInterval {
        let refreshTime: TimeInterval
        if let last = refreshTimeByKey[key] {
            // A refresh still waiting covers this event; one already run sets
            // when the next may start.
            refreshTime = last > now ? last : max(now, last + minimumGap)
        } else {
            refreshTime = now
        }
        refreshTimeByKey[key] = refreshTime
        return refreshTime - now
    }

    mutating func forget(_ key: Key) {
        refreshTimeByKey.removeValue(forKey: key)
    }
}
