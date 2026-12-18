import Foundation

/// The word at a position on screen, with what the rows around it may add.
///
/// Full-screen programs such as Claude Code break a long path across rows
/// themselves, so the terminal doesn't know the rows belong together. A word
/// that runs to the right edge may continue on the next row, and one that
/// starts a row may continue the row above. Whether it really does is for the
/// caller to decide, by checking that a reading names something that exists.
struct TerminalWrappedWord {
    /// How far short of the right edge a program may stop before wrapping.
    private static let wrapMargin = 6
    /// The most rows a wrapped word is followed across, each way.
    private static let maximumWrappedRows = 3

    /// The characters of the row holding the position.
    let characters: [Character]
    /// Where the word lies in ``characters``.
    let range: ClosedRange<Int>
    /// The word joined with its neighbors, longest first, ending with the word
    /// alone. The end of a wrapped path can also name an unrelated file, so
    /// the longest reading that exists is the right one.
    let readings: [String]

    /// Reads the word at `column` of `row`, or returns `nil` on blank space.
    init?(row: Int, column: Int, columns: Int, text: (Int) -> String?) {
        guard let line = text(row) else { return nil }
        let characters = Array(line)
        guard characters.indices.contains(column), !characters[column].isWhitespace else { return nil }
        var start = column
        while start > 0, !characters[start - 1].isWhitespace { start -= 1 }
        var end = column
        while end + 1 < characters.count, !characters[end + 1].isWhitespace { end += 1 }

        // What the rows above and below add, nearest first.
        var above = [""]
        if characters[..<start].allSatisfy(\.isWhitespace) {
            for offset in 1...Self.maximumWrappedRows {
                guard let previous = text(row - offset).map(Self.trimmingEnd),
                      previous.count >= columns - Self.wrapMargin,
                      let word = previous.split(whereSeparator: \.isWhitespace).last else { break }
                above.append(word + (above.last ?? ""))
                guard previous.drop(while: \.isWhitespace).count == word.count else { break }
            }
        }
        var below = [""]
        if characters[(end + 1)...].allSatisfy(\.isWhitespace), end + 1 >= columns - Self.wrapMargin {
            for offset in 1...Self.maximumWrappedRows {
                guard let next = text(row + offset).map(Self.trimmingEnd),
                      let word = next.split(whereSeparator: \.isWhitespace).first else { break }
                below.append((below.last ?? "") + word)
                guard next.count >= columns - Self.wrapMargin,
                      next.drop(while: \.isWhitespace).count == word.count else { break }
            }
        }

        let word = String(characters[start...end])
        self.characters = characters
        range = start...end
        readings = above.reversed().flatMap { prefix in below.reversed().map { prefix + word + $0 } }
    }

    private static func trimmingEnd(_ line: String) -> String {
        String(line.reversed().drop(while: \.isWhitespace).reversed())
    }
}
