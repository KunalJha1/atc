import Foundation
import os

/// Parsed git index files, keyed by path and the index file's stat.
///
/// Every pane in a repository rebuilds its watch plan when Git metadata
/// changes, and each rebuild parsed the whole index. Panes that share a
/// repository now share one parse per index version. Git replaces the index
/// file to change it, so a changed index has a new size or modification time.
/// The dirty check and the watch plan share entries: a parse depends only on
/// the file's bytes, and callers check the header against their own limits.
final class GitIndexSnapshotParseCache: Sendable {
    struct Key: Hashable, Sendable {
        let path: String
        let stat: GitIndexStatSignature

        /// The key for the index at `path` as it is now, or nil if it can't be read.
        /// Stats with the system reader so injected test readers see no extra calls.
        static func current(path: String) -> Key? {
            SystemGitFileStatusReader().status(atPath: path).map { Key(path: path, stat: $0.indexStatSignature) }
        }

        /// Whether the index at `path` still has this stat.
        var isCurrent: Bool { Self.current(path: path) == self }
    }

    struct Result: Sendable {
        let header: GitIndexHeaderSummary
        let snapshot: GitIndexSnapshot
    }

    private struct State {
        var resultsByKey: [Key: Result] = [:]
        var insertionOrder: [Key] = []
        var hitCount = 0
    }

    private let maximumEntryCount: Int
    private let state = OSAllocatedUnfairLock(initialState: State())

    init(maximumEntryCount: Int = 16) {
        self.maximumEntryCount = max(1, maximumEntryCount)
    }

    /// How many lookups were answered from the cache. For tests.
    var hitCount: Int { state.withLock { $0.hitCount } }

    func result(for key: Key) -> Result? {
        state.withLock { state in
            guard let result = state.resultsByKey[key] else { return nil }
            state.hitCount += 1
            return result
        }
    }

    func store(_ result: Result, for key: Key) {
        state.withLock { state in
            if state.resultsByKey.updateValue(result, forKey: key) == nil {
                state.insertionOrder.append(key)
            }
            while state.insertionOrder.count > maximumEntryCount {
                state.resultsByKey.removeValue(forKey: state.insertionOrder.removeFirst())
            }
        }
    }
}
