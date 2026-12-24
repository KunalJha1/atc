/// A 64-bit FNV-1a hash of what an index tracks: paths, modes and object IDs.
struct GitIndexContentHash: Sendable {
    private var hash: UInt64 = 14_695_981_039_346_656_037

    mutating func append(_ byte: UInt8) {
        hash ^= UInt64(byte)
        hash = hash &* 1_099_511_628_211
    }

    mutating func append(_ value: UInt32) {
        append(UInt8(truncatingIfNeeded: value >> 24))
        append(UInt8(truncatingIfNeeded: value >> 16))
        append(UInt8(truncatingIfNeeded: value >> 8))
        append(UInt8(truncatingIfNeeded: value))
    }

    mutating func append(_ bytes: ArraySlice<UInt8>) {
        for byte in bytes { append(byte) }
    }

    /// The hash as 16 lowercase hex digits.
    var signature: String {
        let digits = String(hash, radix: 16)
        return String(repeating: "0", count: 16 - digits.count) + digits
    }
}
