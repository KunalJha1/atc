/// Absolute paths under one root, stored back to back.
///
/// A repository can track tens of thousands of files, and a watcher keeps all
/// of their paths for as long as a workspace is open. As separate strings each
/// one costs an allocation and repeats the root.
public struct GitTrackedPathList: Equatable, Sendable, RandomAccessCollection, ExpressibleByArrayLiteral {
    private let root: String
    /// Every path without `root`, as UTF-8.
    private var bytes: [UInt8] = []
    /// Where each path ends in `bytes`.
    private var ends: [UInt32] = []

    /// Packs `paths`, keeping their order.
    ///
    /// - Parameters:
    ///   - paths: Absolute paths.
    ///   - root: A prefix that every path starts with.
    public init(_ paths: some Sequence<String>, root: String = "") {
        self.root = root
        let rootLength = root.utf8.count
        for path in paths {
            assert(path.utf8.starts(with: root.utf8))
            bytes.append(contentsOf: path.utf8.dropFirst(rootLength))
            ends.append(UInt32(bytes.count))
        }
        bytes.shrinkToFit()
        ends.shrinkToFit()
    }

    /// Packs the listed paths without a shared root.
    public init(arrayLiteral elements: String...) {
        self.init(elements)
    }

    /// The index of the first path.
    public var startIndex: Int { 0 }
    /// One past the index of the last path.
    public var endIndex: Int { ends.count }

    /// The absolute path at `position`.
    public subscript(position: Int) -> String {
        let start = position == 0 ? 0 : Int(ends[position - 1])
        return root + String(decoding: bytes[start..<Int(ends[position])], as: UTF8.self)
    }
}

private extension Array {
    /// Gives back the spare room left by appending.
    mutating func shrinkToFit() {
        guard capacity > count else { return }
        self = Array(unsafeUninitializedCapacity: count) { buffer, initialized in
            _ = buffer.initialize(from: self)
            initialized = count
        }
    }
}
