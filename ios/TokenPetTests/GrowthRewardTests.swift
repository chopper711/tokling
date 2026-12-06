import XCTest
@testable import TokenPet

/// 成就和外观奖励绑定：哪些要锁、怎么解锁、老用户保留正在用的
@MainActor
final class GrowthRewardTests: XCTestCase {
    func testEveryBadgeButOneHasReward() {
        XCTAssertEqual(Growth.badges.filter { $0.reward == nil }.map(\.id), ["v-100k"])
        // 一样奖励只对应一个成就
        let rewards = Growth.badges.compactMap(\.reward)
        for r in rewards { XCTAssertEqual(rewards.filter { $0 == r }.count, 1, r.name) }
    }

    func testRewardMapping() {
        let want: [String: Reward] = [
            "link": .theme("magenta"), "streak7": .style(.cat), "maxed": .style(.crt), "clean": .theme("aurora"),
            "night": .theme("mono"), "streak100": .style(.mecha), "x10": .theme("lava"), "t-1e10": .theme("holo"),
            "streak30": .theme("matrix"), "v-10k": .theme("gold"), "t-1e9": .accessory(.antenna),
            "v-1k": .accessory(.headphones), "t-1e11": .accessory(.crown), "t-1e12": .accessory(.halo),
        ]
        for (id, r) in want { XCTAssertEqual(Growth.badges.first { $0.id == id }?.reward, r, id) }
    }

    func testLockedListsComeFromRewards() {
        XCTAssertEqual(Growth.lockedStyles, [.cat, .crt, .mecha])
        XCTAssertEqual(Set(Growth.lockedThemes), ["magenta", "aurora", "mono", "holo", "matrix", "lava", "gold"])
        // 一直能用的
        for st in [PetStyle.visor, .pixel, .ring] { XCTAssertTrue(Growth.isOpen(.style(st), unlocked: [])) }
        for t in ["neon", "amber"] { XCTAssertTrue(Growth.isOpen(.theme(t), unlocked: [])) }
        XCTAssertTrue(Growth.isOpen(.accessory(.none), unlocked: []))
    }

    func testCoreMigratesToVisor() {
        let d = UserDefaults(suiteName: "migrate-test")!
        d.removePersistentDomain(forName: "migrate-test")
        d.set("core", forKey: "petStyle")
        PetStyle.migrateStored(d)
        XCTAssertEqual(d.string(forKey: "petStyle"), "visor")
        d.set("cat", forKey: "petStyle")
        PetStyle.migrateStored(d)
        XCTAssertEqual(d.string(forKey: "petStyle"), "cat")
        XCTAssertNil(PetStyle(rawValue: "core"))
        XCTAssertEqual(PetStyle.allCases.count, 6)
    }

    func testUnlockOnlyByBadge() {
        XCTAssertFalse(Growth.isOpen(.style(.cat), unlocked: []))
        XCTAssertTrue(Growth.isOpen(.style(.cat), unlocked: ["streak7"]))
        XCTAssertFalse(Growth.isOpen(.style(.mecha), unlocked: ["streak7", "streak30"]))
        XCTAssertTrue(Growth.isOpen(.theme("magenta"), unlocked: ["link"]))
    }

    func testLockedHint() {
        var s = GrowthStats()
        let cal = Calendar.current
        for i in 0..<3 { s.days[GrowthStats.key(cal.date(byAdding: .day, value: -i, to: Date())!)] = 1 }
        XCTAssertEqual(Growth.lockedHint(.style(.cat), stats: s), "「猫眼」要连续 7 天都在用 AI 才解锁，现在到 42%")
        XCTAssertEqual(Growth.lockedHint(.theme("mono"), stats: GrowthStats()), "「白色极简」要凌晨 2 点到 5 点还在跑 AI 才解锁")
        XCTAssertEqual(Growth.lockedHint(.style(.visor), stats: s), "")
    }

    func testLegacyKeepOnlyNewlyLockedInUse() {
        // 正在用猫眼 + 品红，还没解锁：都记下来保留
        var k = Growth.legacyKeep(theme: "magenta", style: "cat", unlocked: [])
        XCTAssertEqual(k.theme, "magenta"); XCTAssertEqual(k.style, "cat")
        // 已经靠成就解锁的不用记
        k = Growth.legacyKeep(theme: "magenta", style: "cat", unlocked: ["link", "streak7"])
        XCTAssertNil(k.theme); XCTAssertNil(k.style)
        // 一直能用的、没存过的都不记
        k = Growth.legacyKeep(theme: "neon", style: "ring", unlocked: [])
        XCTAssertNil(k.theme); XCTAssertNil(k.style)
        k = Growth.legacyKeep(theme: nil, style: nil, unlocked: [])
        XCTAssertNil(k.theme); XCTAssertNil(k.style)
    }

    func testMigrateLooksKeepsThenDropsAfterSwitch() throws {
        let name = "growth-reward-test"
        let d = try XCTUnwrap(UserDefaults(suiteName: name))
        d.removePersistentDomain(forName: name)
        defer { d.removePersistentDomain(forName: name) }
        d.set("mecha", forKey: "petStyle")
        d.set("aurora", forKey: "theme")
        GrowthStore.migrateLooks(d, unlocked: [])
        XCTAssertEqual(d.string(forKey: GrowthStore.legacyStyleKey), "mecha")
        XCTAssertEqual(d.string(forKey: GrowthStore.legacyThemeKey), "aurora")
        // 只迁一次：之后再改成别的锁着的也不会被记成保留
        d.set("crt", forKey: "petStyle")
        GrowthStore.migrateLooks(d, unlocked: [])
        XCTAssertNil(d.string(forKey: GrowthStore.legacyStyleKey)) // 换走了，标记清掉
        XCTAssertEqual(d.string(forKey: GrowthStore.legacyThemeKey), "aurora")
    }

    func testToastLine() {
        let cat = try! XCTUnwrap(Growth.badges.first { $0.id == "streak7" })
        XCTAssertEqual(UnlockToast.line(cat), "连续 7 天都在用 AI，解锁了眼睛「猫眼」")
        let ant = try! XCTUnwrap(Growth.badges.first { $0.id == "t-1e9" })
        XCTAssertEqual(UnlockToast.line(ant), "累计吃掉 10 亿 token，解锁了饰品「天线」，已经戴上了")
    }
}
