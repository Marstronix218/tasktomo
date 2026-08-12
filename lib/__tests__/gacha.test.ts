import { describe, it, expect } from "vitest"
import {
  coinsForCompletion,
  rollGacha,
  rarityOf,
  DUPLICATE_REFUND,
  GACHA_ROLL_COST,
  PITY_THRESHOLD,
  CHARACTER_RARITY,
} from "@/lib/gacha"
import { ALL_CHARACTERS } from "@/lib/characters"

/** Deterministic rng that returns the given values in order (then repeats the last). */
function seededRng(...values: number[]) {
  let i = 0
  return () => values[Math.min(i++, values.length - 1)]
}

describe("coinsForCompletion", () => {
  it("awards half the XP gained (Easy=5, Medium=10, Hard=15)", () => {
    expect(coinsForCompletion(10)).toBe(5)
    expect(coinsForCompletion(20)).toBe(10)
    expect(coinsForCompletion(30)).toBe(15)
  })

  it("flows the streak multiplier through (Hard at 1.5x = 45 XP -> 22 coins)", () => {
    expect(coinsForCompletion(45)).toBe(22)
  })

  it("never awards zero coins", () => {
    expect(coinsForCompletion(1)).toBe(1)
    expect(coinsForCompletion(0)).toBe(1)
  })
})

describe("rollGacha", () => {
  const freePool = [1, 2, 3, 4, 5]

  it("returns null for an empty pool", () => {
    expect(rollGacha({ poolIds: [], unlockedIds: [], rollsSinceNew: 0 })).toBeNull()
  })

  it("marks a locked character as new with no refund", () => {
    // rng 0 -> Common bucket, first character (Mika, id 1)
    const r = rollGacha({ poolIds: freePool, unlockedIds: [2, 3], rollsSinceNew: 0, rng: seededRng(0, 0) })
    expect(r).toEqual({ characterId: 1, rarity: "Common", isNew: true, refund: 0 })
  })

  it("marks an already-unlocked character as duplicate with a rarity-scaled refund", () => {
    const r = rollGacha({ poolIds: freePool, unlockedIds: [1, 2, 3], rollsSinceNew: 0, rng: seededRng(0, 0) })
    expect(r).toMatchObject({ characterId: 1, isNew: false, refund: DUPLICATE_REFUND.Common })
  })

  it("refunds more for rarer duplicates", () => {
    // rng 0.99 -> last rarity bucket present (Rare in the free pool: Suzu, Aya)
    const r = rollGacha({ poolIds: freePool, unlockedIds: freePool, rollsSinceNew: 0, rng: seededRng(0.99, 0) })
    expect(r!.rarity).toBe("Rare")
    expect(r!.refund).toBe(DUPLICATE_REFUND.Rare)
    expect(DUPLICATE_REFUND.Legendary).toBeGreaterThan(DUPLICATE_REFUND.Common)
  })

  it("pity guarantees a new companion on the PITY_THRESHOLD-th roll", () => {
    // Only id 5 (Aya, Rare) is locked; rng 0 would normally land on Common id 1.
    const r = rollGacha({
      poolIds: freePool,
      unlockedIds: [1, 2, 3, 4],
      rollsSinceNew: PITY_THRESHOLD - 1,
      rng: seededRng(0, 0),
    })
    expect(r).toMatchObject({ characterId: 5, isNew: true, refund: 0 })
  })

  it("pity is a no-op when everything is already unlocked", () => {
    const r = rollGacha({ poolIds: freePool, unlockedIds: freePool, rollsSinceNew: 99, rng: seededRng(0, 0) })
    expect(r!.isNew).toBe(false)
  })

  it("always returns a character from the pool", () => {
    for (const seed of [0, 0.25, 0.5, 0.75, 0.999]) {
      const r = rollGacha({ poolIds: freePool, unlockedIds: [], rollsSinceNew: 0, rng: seededRng(seed, seed) })
      expect(freePool).toContain(r!.characterId)
    }
  })

  it("duplicate refunds never exceed the roll cost", () => {
    for (const refund of Object.values(DUPLICATE_REFUND)) {
      expect(refund).toBeLessThan(GACHA_ROLL_COST)
    }
  })
})

describe("CHARACTER_RARITY", () => {
  it("covers every built-in character", () => {
    for (const c of ALL_CHARACTERS) {
      expect(CHARACTER_RARITY[c.id], `character ${c.name} (id ${c.id}) has no rarity`).toBeDefined()
    }
  })

  it("defaults unknown ids (custom characters) to Common", () => {
    expect(rarityOf(999999)).toBe("Common")
  })
})
