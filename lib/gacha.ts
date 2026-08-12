// Gacha economy: coins are earned alongside XP and spent on companion rolls.
// All helpers here are pure — the dashboard owns the state, this owns the rules.

export type Rarity = "Common" | "Rare" | "Epic" | "Legendary"

/** One roll of the gacha. */
export const GACHA_ROLL_COST = 100

/** New accounts start with exactly one free roll (schema default on `coins`). */
export const STARTER_COINS = 100

/**
 * A roll that lands on an already-unlocked companion refunds part of the cost,
 * scaled by rarity, so duplicates sting less the rarer they are.
 */
export const DUPLICATE_REFUND: Record<Rarity, number> = {
  Common: 30,
  Rare: 40,
  Epic: 60,
  Legendary: 80,
}

/** Every PITY_THRESHOLD-th roll without a new companion is guaranteed to be new. */
export const PITY_THRESHOLD = 5

/** Relative odds of each rarity bucket (normalized over the buckets present in the pool). */
export const RARITY_WEIGHT: Record<Rarity, number> = {
  Common: 55,
  Rare: 30,
  Epic: 12,
  Legendary: 3,
}

/** Rarity of each built-in character (lib/characters.ts ids). Free pool is ids 1–5. */
export const CHARACTER_RARITY: Record<number, Rarity> = {
  1: "Common", // Mika
  2: "Common", // Riku
  3: "Rare", // Suzu
  4: "Common", // Haru
  5: "Rare", // Aya
  6: "Rare", // Kuro
  7: "Epic", // Sera
  8: "Epic", // Zero
  9: "Legendary", // Chi
  10: "Legendary", // Velvet
}

export const RARITY_ORDER: Rarity[] = ["Common", "Rare", "Epic", "Legendary"]

export function rarityOf(characterId: number): Rarity {
  return CHARACTER_RARITY[characterId] ?? "Common"
}

/**
 * Coins earned by a completion: half the (already streak-multiplied) XP, min 1.
 * Easy=5, Medium=10, Hard=15 at 1×; the streak multiplier flows through xpGained.
 */
export function coinsForCompletion(xpGained: number): number {
  return Math.max(1, Math.floor(xpGained / 2))
}

export interface GachaRollInput {
  /** Character ids the user can pull from (already plan-gated). */
  poolIds: number[]
  /** Character ids the user already owns. */
  unlockedIds: number[]
  /** Consecutive rolls that produced duplicates (pity counter). */
  rollsSinceNew: number
  /** Injectable for tests; returns [0, 1). */
  rng?: () => number
}

export interface GachaRollResult {
  characterId: number
  rarity: Rarity
  isNew: boolean
  /** Coins returned to the user (0 for a new companion). */
  refund: number
}

/**
 * Resolve one gacha roll. Picks a rarity bucket by weight (among rarities
 * present in the candidate set), then a uniform character within it. Pity:
 * once `rollsSinceNew` reaches PITY_THRESHOLD - 1, the roll is drawn from
 * still-locked characters only, so every PITY_THRESHOLD-th roll is new.
 *
 * Does not check or spend coins — the caller owns the balance.
 * Returns null when the pool is empty.
 */
export function rollGacha({ poolIds, unlockedIds, rollsSinceNew, rng = Math.random }: GachaRollInput): GachaRollResult | null {
  if (poolIds.length === 0) return null

  const unlocked = new Set(unlockedIds)
  const lockedIds = poolIds.filter((id) => !unlocked.has(id))
  const pityActive = rollsSinceNew >= PITY_THRESHOLD - 1 && lockedIds.length > 0
  const candidates = pityActive ? lockedIds : poolIds

  const buckets = new Map<Rarity, number[]>()
  for (const id of candidates) {
    const rarity = rarityOf(id)
    buckets.set(rarity, [...(buckets.get(rarity) ?? []), id])
  }

  const presentRarities = RARITY_ORDER.filter((r) => buckets.has(r))
  const totalWeight = presentRarities.reduce((sum, r) => sum + RARITY_WEIGHT[r], 0)
  let ticket = rng() * totalWeight
  let picked: Rarity = presentRarities[presentRarities.length - 1]
  for (const rarity of presentRarities) {
    ticket -= RARITY_WEIGHT[rarity]
    if (ticket < 0) {
      picked = rarity
      break
    }
  }

  const bucket = buckets.get(picked)!
  const characterId = bucket[Math.min(Math.floor(rng() * bucket.length), bucket.length - 1)]
  const isNew = !unlocked.has(characterId)

  return {
    characterId,
    rarity: rarityOf(characterId),
    isNew,
    refund: isNew ? 0 : DUPLICATE_REFUND[rarityOf(characterId)],
  }
}
