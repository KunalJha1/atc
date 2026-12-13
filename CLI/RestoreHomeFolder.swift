import Foundation

/// Where to reopen a Claude chat that was started in the home folder.
///
/// Claude never remembers that the home folder is trusted, so a chat resumed
/// there asks again every time. Such a chat usually works in one project, so
/// reopen it in that project if Claude already trusts it.
struct RestoreHomeFolder {
    let home: String
    /// Folders the user has told Claude to trust, resolved, without `home`.
    let trusted: Set<String>

    init(home: String, claudeConfig: Data) {
        self.home = Self.resolved(home)
        let config = (try? JSONSerialization.jsonObject(with: claudeConfig)) as? [String: Any]
        let projects = config?["projects"] as? [String: [String: Any]] ?? [:]
        trusted = Set(projects.filter { $0.value["hasTrustDialogAccepted"] as? Bool == true }.map { Self.resolved($0.key) })
            .subtracting([self.home, "/"])
    }

    func isHome(_ path: String) -> Bool { Self.resolved(path) == home }

    /// The trusted folder most of `transcript` was written in.
    func folder(transcript: Data) -> String? {
        var counts: [String: Int] = [:]
        var roots: [String: String?] = [:]
        let key = Data(#""cwd":""#.utf8), quote = UInt8(ascii: "\"")
        var rest = transcript[...]
        // Quotes inside message text are escaped, so this only finds the field.
        while let match = rest.range(of: key) {
            rest = rest[match.upperBound...]
            guard let end = rest.firstIndex(of: quote) else { break }
            let path = String(decoding: rest[..<end], as: UTF8.self)
            rest = rest[end...]
            let root = roots[path] ?? trustedRoot(of: path)
            roots[path] = .some(root)
            if let root { counts[root, default: 0] += 1 }
        }
        return counts.max { ($0.value, $1.key) < ($1.value, $0.key) }?.key
    }

    private func trustedRoot(of path: String) -> String? {
        var folder = Self.resolved(path)
        while folder.hasPrefix("/"), folder != "/", folder != home {
            var isDirectory: ObjCBool = false
            if trusted.contains(folder),
               FileManager.default.fileExists(atPath: folder, isDirectory: &isDirectory), isDirectory.boolValue {
                return folder
            }
            folder = (folder as NSString).deletingLastPathComponent
        }
        return nil
    }

    private static func resolved(_ path: String) -> String {
        URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
    }
}
