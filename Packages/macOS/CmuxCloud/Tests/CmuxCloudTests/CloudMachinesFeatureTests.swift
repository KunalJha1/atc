import CmuxSettings
import Foundation
import Testing
@testable import CmuxCloud

@Suite struct CloudMachinesFeatureTests {
    /// ATC has no cloud, so nothing may offer it: not on a fresh install, and
    /// not where an older build or a setting had turned it on.
    @Test(arguments: [nil, true, false]) func isNeverOffered(saved: Bool?) throws {
        let suite = "atc.cloud.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        if let saved { defaults.set(saved, forKey: BetaFeaturesCatalogSection().cloudMachines.userDefaultsKey) }
        let policy = ManagedDevicePolicy(defaults: defaults, releaseDomainDefaults: nil, forcedObject: { _, _ in nil })
        #expect(!CloudMachinesFeature.isAvailable(policy: policy))
        #expect(!CloudMachinesFeature.isEnabled(defaults: defaults, policy: policy))
    }
}
