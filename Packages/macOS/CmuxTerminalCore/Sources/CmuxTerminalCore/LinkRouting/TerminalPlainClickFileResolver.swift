public import Foundation

/// Finds the file an ordinary click, with no modifier held, should open.
///
/// Only text that plainly names a file counts: a path or `file://` link ending
/// in a Markdown extension, or any other `file://` link. Everything else on
/// screen keeps its usual click, and web links still need a modifier.
///
/// A path that a program wrapped across rows is joined back together, and kept
/// only when the result names something that exists.
public struct TerminalPlainClickFileResolver: Sendable {
    /// Quotes, brackets and punctuation that surround a path in prose.
    private static let wrappers = CharacterSet(charactersIn: "`'\"“”‘’()[]{}<>,;:!?*|")

    private let resolver: TerminalPathResolver
    private let opensPath: @Sendable (_ path: String, _ isFileURL: Bool) -> Bool

    /// Creates a resolver.
    ///
    /// - Parameters:
    ///   - resolver: Turns text into existing paths.
    ///   - opensPath: Whether a click may open an existing path. The second
    ///     argument says whether it was written as a `file://` link.
    public init(
        resolver: TerminalPathResolver = TerminalPathResolver(),
        opensPath: @escaping @Sendable (_ path: String, _ isFileURL: Bool) -> Bool
    ) {
        self.resolver = resolver
        self.opensPath = opensPath
    }

    /// The file named by a link's own target.
    public func path(link: String, cwd: String?) -> String? {
        let name = link.lowercased()
        let isFileURL = name.contains("file://")
        guard isFileURL || [".md", ".markdown", ".mkd", ".mdx"].contains(where: name.contains),
              let path = resolver.resolveOpenURLFilePath(link, cwd: cwd),
              opensPath(path, isFileURL) else { return nil }
        return path
    }

    /// The file named by the text at a position on screen.
    ///
    /// - Parameters:
    ///   - row: The zero-based row on screen.
    ///   - column: The zero-based column in that row.
    ///   - columns: The width of the screen.
    ///   - cwd: The folder relative paths start from.
    ///   - text: The text of a row, or `nil` outside the screen.
    public func path(
        row: Int,
        column: Int,
        columns: Int,
        cwd: String?,
        text: (Int) -> String?
    ) -> String? {
        guard let word = TerminalWrappedWord(row: row, column: column, columns: columns, text: text) else {
            return nil
        }
        for reading in word.readings {
            let unwrapped = reading.trimmingCharacters(in: Self.wrappers)
            for spelling in unwrapped == reading ? [reading] : [reading, unwrapped] {
                if let path = path(link: spelling, cwd: cwd) { return path }
            }
            // Part of a web link is not a local file.
            if reading.contains("://"), !reading.lowercased().contains("file://") { return nil }
        }
        // Part of the word, such as the target in `[plan](docs/plan.md)`.
        let isWrapper = { (character: Character) in
            character.unicodeScalars.allSatisfy(Self.wrappers.contains)
        }
        let characters = word.characters
        guard !isWrapper(characters[column]) else { return nil }
        var (start, end) = (word.range.lowerBound, word.range.upperBound)
        while let last = characters[start..<column].lastIndex(where: isWrapper) { start = last + 1 }
        if let first = characters[column...end].firstIndex(where: isWrapper) { end = first - 1 }
        return path(link: String(characters[start...end]), cwd: cwd)
    }
}
