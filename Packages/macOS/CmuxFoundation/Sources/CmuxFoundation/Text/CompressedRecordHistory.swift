public import Foundation

/// The newest records of a log, kept for a replay that rarely happens.
///
/// Records are stored in order, each with a sequence number that grows. Older
/// ones are compressed in blocks, since similar lines of text shrink to a
/// fraction of their size, and only the blocks a replay needs are read back.
/// Adding a record compresses at most one block.
public struct CompressedRecordHistory: Sendable {
    private struct Block: Sendable {
        let firstSequence: Int64
        let highestSequence: Int64
        let count: Int
        /// Records already dropped from the front of the block.
        var dropped = 0
        let data: Data
        let isCompressed: Bool
    }

    private struct Record: Sendable {
        let sequence: Int64
        let data: Data
    }

    /// The most records kept. Older ones are dropped.
    public let limit: Int
    /// The number of records kept now.
    public private(set) var count = 0

    private let blockSize: Int
    private var blocks: [Block] = []
    private var recent: [Record] = []

    /// Creates an empty history.
    ///
    /// - Parameters:
    ///   - limit: The most records to keep.
    ///   - blockSize: How many records are compressed together.
    public init(limit: Int, blockSize: Int = 64) {
        self.limit = max(1, limit)
        self.blockSize = max(1, blockSize)
    }

    /// Whether no records are kept.
    public var isEmpty: Bool { count == 0 }

    /// The sequence number of the oldest record kept.
    public var firstSequence: Int64? {
        guard let block = blocks.first else { return recent.first?.sequence }
        guard block.dropped > 0 else { return block.firstSequence }
        return Self.records(in: block).first?.sequence
    }

    /// Adds the newest record and drops the oldest if there are too many.
    public mutating func append(sequence: Int64, _ data: Data) {
        recent.append(Record(sequence: sequence, data: data))
        count += 1
        if recent.count >= blockSize { packRecent() }
        while count > limit { dropOldest() }
    }

    /// The records newer than `sequence`, oldest first.
    public func records(after sequence: Int64) -> [Data] {
        let packed = blocks.lazy
            .filter { $0.highestSequence > sequence }
            .flatMap { Self.records(in: $0) }
        return (Array(packed) + recent).filter { $0.sequence > sequence }.map(\.data)
    }

    /// Every record kept, oldest first.
    public func allRecords() -> [Data] {
        blocks.flatMap { Self.records(in: $0).map(\.data) } + recent.map(\.data)
    }

    /// Drops every record.
    public mutating func removeAll() {
        blocks.removeAll()
        recent.removeAll()
        count = 0
    }

    private mutating func dropOldest() {
        if blocks.isEmpty {
            recent.removeFirst()
        } else {
            blocks[0].dropped += 1
            if blocks[0].dropped == blocks[0].count { blocks.removeFirst() }
        }
        count -= 1
    }

    private mutating func packRecent() {
        guard let first = recent.first, let highest = recent.map(\.sequence).max() else { return }
        var plain = Data()
        plain.reserveCapacity(recent.reduce(0) { $0 + $1.data.count + 12 })
        for record in recent {
            withUnsafeBytes(of: record.sequence.littleEndian) { plain.append(contentsOf: $0) }
            withUnsafeBytes(of: UInt32(record.data.count).littleEndian) { plain.append(contentsOf: $0) }
            plain.append(record.data)
        }
        let compressed = try? (plain as NSData).compressed(using: .lzfse) as Data
        blocks.append(Block(
            firstSequence: first.sequence,
            highestSequence: highest,
            count: recent.count,
            // A compressed buffer can be much larger than what it holds.
            data: compressed.map { Data(Array($0)) } ?? plain,
            isCompressed: compressed != nil
        ))
        recent.removeAll(keepingCapacity: true)
    }

    private static func records(in block: Block) -> [Record] {
        let plain: Data
        if block.isCompressed {
            guard let read = try? (block.data as NSData).decompressed(using: .lzfse) as Data else { return [] }
            plain = read
        } else {
            plain = block.data
        }
        return plain.withUnsafeBytes { bytes in
            var records: [Record] = []
            records.reserveCapacity(block.count)
            var offset = 0
            while offset + 12 <= bytes.count {
                let sequence = Int64(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: Int64.self))
                let length = Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset + 8, as: UInt32.self)))
                offset += 12
                guard offset + length <= bytes.count else { break }
                records.append(Record(sequence: sequence, data: Data(bytes[offset ..< offset + length])))
                offset += length
            }
            return Array(records.dropFirst(block.dropped))
        }
    }
}
