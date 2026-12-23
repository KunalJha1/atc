import Dispatch
import Foundation

/// Parses bounded Git index bytes without performing filesystem I/O.
struct GitIndexSnapshotParser: Sendable {
    private static let hexAlphabet = Array("0123456789abcdef".utf8)

    /// Summarizes the index header when its version and size are valid.
    func headerSummary(data: Data) -> GitIndexHeaderSummary? {
        guard data.count >= 32 else { return nil }
        let bytes = [UInt8](data)
        guard bytes[0] == 0x44, bytes[1] == 0x49,
              bytes[2] == 0x52, bytes[3] == 0x43 else { return nil }
        let version = readBigEndianUInt32(bytes, at: 4)
        guard version == 2 || version == 3 || version == 4 else { return nil }
        return GitIndexHeaderSummary(
            entryCount: Int(readBigEndianUInt32(bytes, at: 8)),
            fileByteCount: Int64(data.count)
        )
    }

    /// Returns the trailing index checksum used as a stable file signature.
    func signature(data: Data) -> String? {
        guard data.count >= 20 else { return nil }
        return hexString(data.suffix(20))
    }

    /// Parses one complete index payload, stopping at its deadline or cancellation.
    func parse(data: Data, deadline: DispatchTime? = nil) -> GitIndexSnapshot? {
        guard let header = headerSummary(data: data),
              !isExpired(deadline) else { return nil }
        let bytes = [UInt8](data)
        let version = readBigEndianUInt32(bytes, at: 4)
        let entryCount = header.entryCount
        let contentEnd = bytes.count - 20
        var offset = 12
        var entries: [GitIndexEntryStat] = []
        entries.reserveCapacity(min(entryCount, 1024))
        // Every parsed entry counts here, including those `entries` leaves out.
        var content = GitIndexContentHash()
        content.append(UInt32(truncatingIfNeeded: entryCount))
        var previousPathBytes: [UInt8] = []

        for _ in 0..<entryCount {
            guard !isExpired(deadline), offset + 62 <= contentEnd else { return nil }
            let entryStart = offset
            let mtimeSeconds = readBigEndianUInt32(bytes, at: offset + 8)
            let mtimeNanoseconds = readBigEndianUInt32(bytes, at: offset + 12)
            let mode = readBigEndianUInt32(bytes, at: offset + 24)
            let size = readBigEndianUInt32(bytes, at: offset + 36)
            let objectIDOffset = offset + 40
            let flags = readBigEndianUInt16(bytes, at: offset + 60)
            let pathLength = Int(flags & 0x0fff)
            let hasExtendedFlags = version >= 3 && (flags & 0x4000) != 0
            var extendedFlags: UInt16 = 0
            offset += 62
            if hasExtendedFlags {
                guard offset + 2 <= contentEnd else { return nil }
                extendedFlags = readBigEndianUInt16(bytes, at: offset)
                offset += 2
            }

            let pathBytes: ArraySlice<UInt8>
            if version == 4 {
                guard let stripLength = readV4StripLength(bytes, offset: &offset),
                      stripLength <= previousPathBytes.count else {
                    return nil
                }
                let suffixStart = offset
                while offset < contentEnd, bytes[offset] != 0 { offset += 1 }
                guard offset < contentEnd else { return nil }
                previousPathBytes.removeLast(stripLength)
                previousPathBytes.append(contentsOf: bytes[suffixStart..<offset])
                pathBytes = previousPathBytes[...]
            } else {
                let pathStart = offset
                if pathLength < 0x0fff {
                    offset += pathLength
                    guard offset < contentEnd else { return nil }
                } else {
                    while offset < contentEnd, bytes[offset] != 0 { offset += 1 }
                    guard offset < contentEnd else { return nil }
                }
                pathBytes = bytes[pathStart..<offset]
            }

            guard isValidEntryPath(pathBytes), let path = utf8String(pathBytes) else { return nil }
            content.append(pathBytes)
            content.append(0 as UInt8)
            content.append(mode)
            content.append(0 as UInt8)
            for index in objectIDOffset..<(objectIDOffset + 20) {
                content.append(Self.hexAlphabet[Int(bytes[index] >> 4)])
                content.append(Self.hexAlphabet[Int(bytes[index] & 0x0f)])
            }
            content.append(0 as UInt8)
            if (flags & 0x8000) == 0,
               (extendedFlags & 0x4000) == 0 {
                entries.append(GitIndexEntryStat(
                    path: path,
                    mode: mode,
                    objectID: hexString(bytes[objectIDOffset..<(objectIDOffset + 20)]),
                    mtimeSeconds: mtimeSeconds,
                    mtimeNanoseconds: mtimeNanoseconds,
                    size: size
                ))
            }

            offset += 1
            if version != 4 {
                let entryLength = offset - entryStart
                offset += (8 - (entryLength % 8)) % 8
            }
        }

        return GitIndexSnapshot(
            entries: entries,
            signature: hexString(bytes[(bytes.count - 20)..<bytes.count]),
            contentSignature: content.signature
        )
    }

    private func isExpired(_ deadline: DispatchTime?) -> Bool {
        WorkspaceChangesCancellationSignal.isCurrentCancelled
            || deadline.map { $0 <= DispatchTime.now() } == true
    }

    private func hexString<S: Sequence>(_ bytes: S) -> String where S.Element == UInt8 {
        var encoded: [UInt8] = []
        encoded.reserveCapacity(bytes.underestimatedCount * 2)
        for byte in bytes {
            encoded.append(Self.hexAlphabet[Int(byte >> 4)])
            encoded.append(Self.hexAlphabet[Int(byte & 0x0f)])
        }
        return String(decoding: encoded, as: UTF8.self)
    }

    /// Whether a path is not empty, not absolute, and has no `..` part.
    private func isValidEntryPath(_ path: ArraySlice<UInt8>) -> Bool {
        let slash = UInt8(ascii: "/"), dot = UInt8(ascii: ".")
        guard let first = path.first, first != slash else { return false }
        var partLength = 0
        var isDots = true
        for byte in path {
            if byte == slash {
                if isDots, partLength == 2 { return false }
                partLength = 0
                isDots = true
            } else {
                partLength += 1
                if byte != dot { isDots = false }
            }
        }
        return !(isDots && partLength == 2)
    }

    /// Decodes valid UTF-8. ASCII, nearly every path, needs no further check.
    private func utf8String(_ bytes: ArraySlice<UInt8>) -> String? {
        if bytes.allSatisfy({ $0 < 0x80 }) { return String(decoding: bytes, as: UTF8.self) }
        return String(data: Data(bytes), encoding: .utf8)
    }

    private func readV4StripLength(_ bytes: [UInt8], offset: inout Int) -> Int? {
        guard offset < bytes.count else { return nil }
        var byte = bytes[offset]
        offset += 1
        var value = Int(byte & 0x7f)
        while (byte & 0x80) != 0 {
            guard offset < bytes.count else { return nil }
            value += 1
            byte = bytes[offset]
            offset += 1
            value = (value << 7) + Int(byte & 0x7f)
        }
        return value
    }

    private func readBigEndianUInt16(_ bytes: [UInt8], at offset: Int) -> UInt16 {
        (UInt16(bytes[offset]) << 8) | UInt16(bytes[offset + 1])
    }

    private func readBigEndianUInt32(_ bytes: [UInt8], at offset: Int) -> UInt32 {
        (UInt32(bytes[offset]) << 24)
            | (UInt32(bytes[offset + 1]) << 16)
            | (UInt32(bytes[offset + 2]) << 8)
            | UInt32(bytes[offset + 3])
    }
}
