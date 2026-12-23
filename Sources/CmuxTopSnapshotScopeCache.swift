import CmuxCore
import Foundation
import os
import Darwin

// Result of probing a single process for its cmux scope. `resolved` means the
// probe completed (the scope may legitimately be absent) within this census.
// `unavailable` means a transient failure (process exited mid-probe, pid reuse,
// or a failed sysctl); later censuses retry rather than retaining an absent scope.
enum CmuxTopProcessScopeProbeResult: Equatable {
    case resolved(CmuxTopProcessScope?)
    case unavailable
}

extension CmuxTopProcessSnapshot {
    static func scopeCacheKey(from kinfo: kinfo_proc) -> CmuxTopProcessScopeCacheKey {
        let startTime = kinfo.kp_proc.p_un.__p_starttime
        return CmuxTopProcessScopeCacheKey(
            pid: Int(kinfo.kp_proc.p_pid),
            startSeconds: Int(startTime.tv_sec),
            startMicroseconds: Int(startTime.tv_usec)
        )
    }

    static func scopeCacheKey(from bsdInfo: proc_bsdinfo) -> CmuxTopProcessScopeCacheKey {
        CmuxTopProcessScopeCacheKey(
            pid: Int(bsdInfo.pbi_pid),
            startSeconds: Int(bsdInfo.pbi_start_tvsec),
            startMicroseconds: Int(bsdInfo.pbi_start_tvusec)
        )
    }

    // Scope belongs to this census only. A failed args read with a still-matching
    // identity is a readable listing with unavailable scope (e.g. another user).
    // An exit/reuse race is unavailable, and the next fresh census retries it.
    // The post-read identity check prevents argv from a reused PID being attached
    // to the older topology record.
    static func cmuxScopeProbe(
        for pid: Int,
        expectedCacheKey: CmuxTopProcessScopeCacheKey
    ) -> CmuxTopProcessScopeProbeResult {
        guard pid > 0, pid <= Int(Int32.max) else { return .unavailable }

        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, Int32(pid)]
        var size: size_t = 0
        guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0,
              size > MemoryLayout<Int32>.size else {
            // Sizing failed: permanent denial if still alive, else exit race.
            return processMatchesKey(pid, expectedCacheKey) ? .resolved(nil) : .unavailable
        }

        var buffer = [UInt8](repeating: 0, count: size)
        let success = buffer.withUnsafeMutableBytes { rawBuffer in
            sysctl(&mib, u_int(mib.count), rawBuffer.baseAddress, &size, nil, 0) == 0
        }
        guard success else {
            return processMatchesKey(pid, expectedCacheKey) ? .resolved(nil) : .unavailable
        }
        guard processMatchesKey(pid, expectedCacheKey) else {
            return .unavailable
        }

        return .resolved(cmuxScope(fromKernProcArgs: Array(buffer.prefix(Int(size)))))
    }

    /// The scope from one read of the process's arguments and environment,
    /// without identity checks: for callers that check identity after reading.
    static func cmuxScopeRead(for pid: Int) -> CmuxTopProcessScope? {
        guard pid > 0, pid <= Int(Int32.max) else { return nil }
        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, Int32(pid)]
        var size: size_t = 0
        guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0,
              size > MemoryLayout<Int32>.size else { return nil }
        var buffer = [UInt8](repeating: 0, count: size)
        let success = buffer.withUnsafeMutableBytes { rawBuffer in
            sysctl(&mib, u_int(mib.count), rawBuffer.baseAddress, &size, nil, 0) == 0
        }
        guard success else { return nil }
        return cmuxScope(fromKernProcArgs: Array(buffer.prefix(Int(size))))
    }

    // True when `pid` is still the same process (same start time) as the key.
    static func processMatchesKey(
        _ pid: Int,
        _ expectedCacheKey: CmuxTopProcessScopeCacheKey
    ) -> Bool {
        guard let process = kinfoProc(for: pid) else { return false }
        return scopeCacheKey(from: process) == expectedCacheKey
    }

    static func cmuxScope(fromKernProcArgs bytes: [UInt8]) -> CmuxTopProcessScope? {
        guard let process = processArgumentsAndEnvironment(
            fromKernProcArgs: bytes, environmentKeyPrefix: Array("CMUX_".utf8)
        ) else {
            return nil
        }
        return cmuxScope(arguments: process.arguments, environment: process.environment)
    }

    static func cmuxScope(arguments: [String], environment: [String: String]) -> CmuxTopProcessScope? {
        if let environmentScope = cmuxScopeFromEnvironment(environment) {
            return environmentScope
        }
        if let hookScope = cmuxHookMonitorScope(arguments: arguments) {
            return hookScope
        }
        return nil
    }

    private static func cmuxScopeFromEnvironment(_ environment: [String: String]) -> CmuxTopProcessScope? {
        let workspaceID = uuidValue(in: environment, keys: ["CMUX_WORKSPACE_ID", "CMUX_TAB_ID"])
        let surfaceID = uuidValue(in: environment, keys: ["CMUX_SURFACE_ID", "CMUX_PANEL_ID"])
        guard workspaceID != nil || surfaceID != nil else { return nil }
        return CmuxTopProcessScope(
            workspaceID: workspaceID,
            surfaceID: surfaceID,
            attributionReason: "cmux-environment"
        )
    }

    private static func cmuxHookMonitorScope(arguments: [String]) -> CmuxTopProcessScope? {
        guard containsSubcommandPath(["hooks", "codex", "monitor"], in: arguments) else {
            return nil
        }
        let workspaceID = uuidOptionValue(in: arguments, names: ["--workspace"])
        let surfaceID = uuidOptionValue(in: arguments, names: ["--surface", "--panel"])
        guard workspaceID != nil || surfaceID != nil else { return nil }
        return CmuxTopProcessScope(
            workspaceID: workspaceID,
            surfaceID: surfaceID,
            attributionReason: "cmux-hook-arguments"
        )
    }

    /// The last path component of argv[0], by string alone. A census checks
    /// every process, and `URL(fileURLWithPath:)` calls `lstat` on the path.
    static func executableBaseName(_ path: String) -> Substring {
        path.split(separator: "/", omittingEmptySubsequences: true).last ?? Substring(path)
    }

    private static func containsSubcommandPath(_ path: [String], in arguments: [String]) -> Bool {
        let normalizedPath = path.map { $0.lowercased() }
        guard !normalizedPath.isEmpty, arguments.count >= normalizedPath.count + 1 else { return false }
        guard executableBaseName(arguments[0]).lowercased() == "cmux" else { return false }
        let subcommands = arguments
            .dropFirst()
            .prefix(normalizedPath.count)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        return Array(subcommands) == normalizedPath
    }

    private static func uuidValue(in environment: [String: String], keys: [String]) -> UUID? {
        for key in keys {
            guard let raw = environment[key]?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !raw.isEmpty,
                  let uuid = UUID(uuidString: raw) else {
                continue
            }
            return uuid
        }
        return nil
    }

    private static func uuidOptionValue(in arguments: [String], names: Set<String>) -> UUID? {
        for index in arguments.indices {
            let argument = arguments[index].trimmingCharacters(in: .whitespacesAndNewlines)
            for name in names {
                let prefix = "\(name)="
                guard argument.hasPrefix(prefix) else { continue }
                let raw = String(argument.dropFirst(prefix.count))
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                guard !raw.isEmpty, let uuid = UUID(uuidString: raw) else { continue }
                return uuid
            }

            guard names.contains(argument) else { continue }
            let valueIndex = arguments.index(after: index)
            guard valueIndex < arguments.endIndex else { continue }
            let raw = arguments[valueIndex].trimmingCharacters(in: .whitespacesAndNewlines)
            guard !raw.isEmpty, let uuid = UUID(uuidString: raw) else { continue }
            return uuid
        }
        return nil
    }

    private static func kinfoProc(for pid: Int) -> kinfo_proc? {
        guard pid > 0, pid <= Int(Int32.max) else { return nil }

        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, Int32(pid)]
        var process = kinfo_proc()
        var length = MemoryLayout<kinfo_proc>.stride
        let result = sysctl(&mib, u_int(mib.count), &process, &length, nil, 0)
        guard result == 0,
              length >= MemoryLayout<kinfo_proc>.stride,
              process.kp_proc.p_pid == pid_t(pid) else {
            return nil
        }
        return process
    }
}

extension CmuxTopProcessArguments {
    func matchesCMUXScope(workspaceId: UUID, surfaceId: UUID) -> Bool {
        guard let scope = CmuxTopProcessSnapshot.cmuxScope(arguments: arguments, environment: environment) else {
            return false
        }
        return scope.workspaceID == workspaceId && scope.surfaceID == surfaceId
    }
}

/// Each process's scope from recent censuses, so a census reads argv and the
/// environment only for processes it has not seen lately.
///
/// An entry is keyed by PID and start time, and kept only while the executable
/// path is unchanged: an exec into another program misses it. An exec of the
/// same program with a different environment keeps the old answer until the
/// entry expires, so entries last ``lifetime`` and are never renewed.
final class CmuxTopProcessScopeMemo: Sendable {
    struct Entry: Sendable {
        let path: String
        let scope: CmuxTopProcessScope?
        let storedAt: Date
    }

    static let lifetime: TimeInterval = 30

    let now: @Sendable () -> Date
    private let entries = OSAllocatedUnfairLock<[CmuxTopProcessScopeCacheKey: Entry]>(initialState: [:])

    init(now: @escaping @Sendable () -> Date = { Date() }) {
        self.now = now
    }

    /// The remembered entry, if it is for the same executable and still fresh.
    func entry(for key: CmuxTopProcessScopeCacheKey, path: String?, now: Date) -> Entry? {
        guard let path, let entry = entries.withLock({ $0[key] }) else { return nil }
        let age = now.timeIntervalSince(entry.storedAt)
        guard entry.path == path, age >= 0, age < Self.lifetime else { return nil }
        return entry
    }

    /// Keeps exactly these entries: the processes the last census saw.
    func replace(with newEntries: [CmuxTopProcessScopeCacheKey: Entry]) {
        entries.withLock { $0 = newEntries }
    }
}
