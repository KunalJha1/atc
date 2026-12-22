import Darwin

/// Reads detailed topology, falling back to public kernel identity when libproc denies it.
struct DarwinProcessInfoReader {
    func readBSDInfo(_ pid: pid_t) -> proc_bsdinfo? {
        if let info = readDetailedBSDInfo(pid) { return info }
        // libproc denies detailed records for other users, even though the
        // public process topology is readable. Keep those parent edges so an
        // unrelated protected process does not disable descendant accounting.
        // Its memory remains unavailable unless the resource APIs can read it.
        return fallbackBSDInfo(pid)
    }
    /// The detailed libproc record, or nil where libproc denies it.
    func readDetailedBSDInfo(_ pid: pid_t) -> proc_bsdinfo? {
        var info = proc_bsdinfo()
        let size = MemoryLayout<proc_bsdinfo>.stride
        return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(size)) == size ? info : nil
    }
    /// Whether no process with this PID exists anymore. A PID that exited
    /// after it was listed holds nothing, so it is absent rather than unreadable.
    func processHasExited(_ pid: pid_t) -> Bool {
        errno = 0
        return kill(pid, 0) != 0 && errno == ESRCH
    }
    /// Reads only the public topology and generation fields needed by the index.
    func fallbackBSDInfo(_ pid: pid_t) -> proc_bsdinfo? {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        var process = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        guard sysctl(&mib, u_int(mib.count), &process, &size, nil, 0) == 0,
              size == MemoryLayout<kinfo_proc>.stride,
              process.kp_proc.p_pid == pid else { return nil }
        return Self.publicBSDInfo(from: process)
    }

    /// The public topology of every process, from one kernel read.
    ///
    /// The same fields as ``fallbackBSDInfo(_:)``. One `KERN_PROC_ALL` read
    /// costs about as much as a single per-PID read, so an enumeration that
    /// meets hundreds of protected processes reads them all at once.
    func publicTopology() -> [pid_t: proc_bsdinfo] {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0]
        for _ in 0..<3 {
            var size = 0
            guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else { return [:] }
            size += size / 8
            var processes = [kinfo_proc](repeating: kinfo_proc(), count: size / MemoryLayout<kinfo_proc>.stride)
            var bytes = processes.count * MemoryLayout<kinfo_proc>.stride
            guard sysctl(&mib, u_int(mib.count), &processes, &bytes, nil, 0) == 0 else {
                if errno == ENOMEM { continue }
                return [:]
            }
            var table: [pid_t: proc_bsdinfo] = [:]
            for process in processes.prefix(bytes / MemoryLayout<kinfo_proc>.stride) {
                if let info = Self.publicBSDInfo(from: process) { table[process.kp_proc.p_pid] = info }
            }
            return table
        }
        return [:]
    }

    private static func publicBSDInfo(from process: kinfo_proc) -> proc_bsdinfo? {
        let pid = process.kp_proc.p_pid
        let start = process.kp_proc.p_un.__p_starttime
        guard start.tv_sec >= 0, start.tv_usec >= 0 else { return nil }
        var info = proc_bsdinfo()
        info.pbi_pid = UInt32(pid)
        info.pbi_ppid = UInt32(max(0, process.kp_eproc.e_ppid))
        info.pbi_pgid = UInt32(max(0, process.kp_eproc.e_pgid))
        info.e_tpgid = UInt32(max(0, process.kp_eproc.e_tpgid))
        info.e_tdev = UInt32(bitPattern: process.kp_eproc.e_tdev)
        info.pbi_start_tvsec = UInt64(start.tv_sec)
        info.pbi_start_tvusec = UInt64(start.tv_usec)
        withUnsafeMutableBytes(of: &info.pbi_comm) { destination in
            withUnsafeBytes(of: process.kp_proc.p_comm) { source in
                destination.copyBytes(from: source.prefix(destination.count - 1))
            }
        }
        return info
    }
}
