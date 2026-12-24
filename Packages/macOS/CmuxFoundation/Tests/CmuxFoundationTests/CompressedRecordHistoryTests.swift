import CmuxFoundation
import Foundation
import Testing

@Suite("Compressed record history")
struct CompressedRecordHistoryTests {
    private func line(_ number: Int) -> Data {
        Data(#"{"category":"surface","name":"surface.focused","seq":\#(number),"type":"event"}"#.utf8)
    }

    @Test(arguments: [1, 63, 64, 65, 200, 1000])
    func returnsTheNewestRecordsInOrder(total: Int) {
        var history = CompressedRecordHistory(limit: 150)
        #expect(history.isEmpty)
        #expect(history.firstSequence == nil)
        for number in 1...total { history.append(sequence: Int64(number), line(number)) }

        let kept = Array(max(1, total - 149)...total)
        #expect(history.count == kept.count)
        #expect(history.firstSequence == Int64(kept[0]))
        #expect(history.allRecords() == kept.map(line))
    }

    @Test func returnsOnlyRecordsNewerThanASequence() {
        var history = CompressedRecordHistory(limit: 300, blockSize: 10)
        // Sequences can skip numbers when several processes share a log.
        for number in 1...95 { history.append(sequence: Int64(number * 3), line(number)) }

        for after in [0, 1, 30, 31, 149, 284, 285, 400] {
            let expected = (1...95).filter { $0 * 3 > after }.map(line)
            #expect(history.records(after: Int64(after)) == expected)
        }
    }

    @Test func keepsRecordsOfAnySize() {
        let records = [Data(), Data("a\nb".utf8), Data(repeating: 7, count: 100_000), Data("é".utf8)]
        var history = CompressedRecordHistory(limit: 10, blockSize: 2)
        for (index, record) in records.enumerated() { history.append(sequence: Int64(index + 1), record) }
        #expect(history.allRecords() == records)
    }

    @Test func startsOverAfterRemovingEverything() {
        var history = CompressedRecordHistory(limit: 20, blockSize: 4)
        for number in 1...30 { history.append(sequence: Int64(number), line(number)) }
        history.removeAll()
        #expect(history.isEmpty)
        #expect(history.allRecords().isEmpty)
        history.append(sequence: 1, line(1))
        #expect(history.allRecords() == [line(1)])
    }
}
