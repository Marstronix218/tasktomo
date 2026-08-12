"use client"

import { useEffect, useRef, useState } from "react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { Coins, Crown, Gift, Lock, Sparkles, UserPlus } from "lucide-react"

import { fireConfettiAt } from "@/lib/confetti"
import {
  GACHA_ROLL_COST,
  PITY_THRESHOLD,
  RARITY_ORDER,
  RARITY_WEIGHT,
  rarityOf,
  type GachaRollResult,
  type Rarity,
} from "@/lib/gacha"
import type { Character } from "@/lib/types"

const RARITY_STYLE: Record<Rarity, { text: string; border: string; glow: string; badge: string }> = {
  Common: {
    text: "text-gray-300",
    border: "border-gray-600",
    glow: "shadow-gray-500/30",
    badge: "bg-gray-700 text-gray-200 border-gray-500",
  },
  Rare: {
    text: "text-blue-300",
    border: "border-blue-500",
    glow: "shadow-blue-500/40",
    badge: "bg-blue-500/20 text-blue-200 border-blue-400",
  },
  Epic: {
    text: "text-purple-300",
    border: "border-purple-500",
    glow: "shadow-purple-500/50",
    badge: "bg-purple-500/20 text-purple-200 border-purple-400",
  },
  Legendary: {
    text: "text-yellow-300",
    border: "border-yellow-500",
    glow: "shadow-yellow-500/50",
    badge: "bg-yellow-500/20 text-yellow-200 border-yellow-400",
  },
}

interface GachaMachineProps {
  coins: number
  /** Full plan-gated pull pool. */
  pool: Character[]
  unlockedIds: number[]
  crewIds: number[]
  maxCompanions: number
  rollsSinceNew: number
  plan: "Free" | "Premium"
  /** Spends coins and resolves the roll; null when the balance is too low. */
  onRoll: () => GachaRollResult | null
  onAddToCrew: (characterId: number) => void
  onUpgrade: () => void
}

export default function GachaMachine({
  coins,
  pool,
  unlockedIds,
  crewIds,
  maxCompanions,
  rollsSinceNew,
  plan,
  onRoll,
  onAddToCrew,
  onUpgrade,
}: GachaMachineProps) {
  const [phase, setPhase] = useState<"idle" | "rolling" | "reveal">("idle")
  const [result, setResult] = useState<GachaRollResult | null>(null)
  const revealRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const unlocked = new Set(unlockedIds)
  const lockedCount = pool.filter((c) => !unlocked.has(c.id)).length
  const allUnlocked = lockedCount === 0
  const canRoll = phase !== "rolling" && !allUnlocked && coins >= GACHA_ROLL_COST
  const rollsUntilPity = Math.max(1, PITY_THRESHOLD - rollsSinceNew)
  const resultCharacter = result ? pool.find((c) => c.id === result.characterId) : undefined

  const handleRoll = () => {
    const rolled = onRoll()
    if (!rolled) return
    setResult(rolled)
    setPhase("rolling")
    timerRef.current = setTimeout(() => {
      setPhase("reveal")
      if (rolled.isNew) fireConfettiAt(revealRef.current)
    }, 1400)
  }

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto pt-14 lg:pt-6">
      <div className="flex items-center justify-between mb-1 gap-3 flex-wrap">
        <h1 className="text-2xl font-bold">Companion Gacha</h1>
        <Badge variant="outline" className="text-yellow-300 border-yellow-500/50 bg-yellow-500/10 text-sm px-3 py-1">
          <Coins className="w-4 h-4 mr-1.5" /> {coins} coins
        </Badge>
      </div>
      <p className="text-gray-400 mb-6 text-sm">
        Complete tasks to earn coins, then roll to unlock new companions for your crew.
      </p>

      <div className="grid lg:grid-cols-5 gap-6">
        {/* Left: the machine */}
        <Card className="bg-gray-900 border-gray-800 text-white lg:col-span-3">
          <CardContent className="p-6 flex flex-col items-center text-center">
            {phase === "reveal" && result && resultCharacter ? (
              <div ref={revealRef} className="animate-gacha-reveal w-full flex flex-col items-center">
                <Badge variant="outline" className={`mb-3 ${RARITY_STYLE[result.rarity].badge}`}>
                  {result.rarity}
                </Badge>
                <Avatar
                  className={`w-32 h-32 border-4 shadow-lg ${RARITY_STYLE[result.rarity].border} ${RARITY_STYLE[result.rarity].glow}`}
                >
                  <AvatarImage src={resultCharacter.avatar} />
                  <AvatarFallback className="text-4xl">{resultCharacter.name[0]}</AvatarFallback>
                </Avatar>
                <p className={`text-xl font-bold mt-3 ${RARITY_STYLE[result.rarity].text}`}>{resultCharacter.name}</p>
                <p className="text-sm text-gray-400">{resultCharacter.personality}</p>
                {result.isNew ? (
                  <>
                    <p className="text-green-400 font-semibold mt-2 flex items-center gap-1">
                      <Sparkles className="w-4 h-4" /> NEW companion unlocked!
                    </p>
                    {crewIds.includes(result.characterId) ? null : crewIds.length < maxCompanions ? (
                      <Button
                        size="sm"
                        onClick={() => onAddToCrew(result.characterId)}
                        className="mt-3 bg-green-600 hover:bg-green-700"
                      >
                        <UserPlus className="w-4 h-4 mr-1.5" /> Add to crew
                      </Button>
                    ) : (
                      <p className="text-xs text-gray-500 mt-2">
                        Crew is full ({maxCompanions}) — swap them in from the Characters page.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-yellow-300 mt-2">
                    Duplicate — {result.refund} coins refunded
                  </p>
                )}
              </div>
            ) : (
              <div className={`py-6 ${phase === "rolling" ? "animate-gacha-shake" : ""}`}>
                <div className="w-32 h-32 rounded-full bg-gradient-to-br from-purple-600 to-pink-600 flex items-center justify-center shadow-lg shadow-purple-500/40">
                  <Gift className="w-14 h-14 text-white" />
                </div>
                <p className="text-sm text-gray-400 mt-4">
                  {phase === "rolling" ? "Rolling..." : allUnlocked ? "Collection complete! 🎉" : "Who will join your crew?"}
                </p>
              </div>
            )}

            <Button
              onClick={handleRoll}
              disabled={!canRoll}
              size="lg"
              className="mt-6 w-full sm:w-auto bg-gradient-to-r from-purple-600 to-pink-600 hover:opacity-90 disabled:opacity-40"
            >
              <Coins className="w-4 h-4 mr-2" />
              {phase === "reveal" ? "Roll again" : "Roll"} · {GACHA_ROLL_COST} coins
            </Button>
            {!allUnlocked && coins < GACHA_ROLL_COST && phase !== "rolling" && (
              <p className="text-xs text-gray-500 mt-2">
                {GACHA_ROLL_COST - coins} more coins to go — every completed task pays out.
              </p>
            )}

            {!allUnlocked && (
              <div className="w-full mt-6">
                <div className="flex justify-between text-xs text-gray-400 mb-1">
                  <span>Pity counter</span>
                  <span>
                    New companion guaranteed within {rollsUntilPity} roll{rollsUntilPity === 1 ? "" : "s"}
                  </span>
                </div>
                <Progress
                  value={(rollsSinceNew / PITY_THRESHOLD) * 100}
                  className="h-1.5 bg-gray-800 [&>div]:bg-pink-500"
                />
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right: odds */}
        <Card className="bg-gray-900 border-gray-800 text-white lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-white">Drop rates</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {RARITY_ORDER.map((rarity) => (
              <div key={rarity} className="flex items-center justify-between text-sm">
                <span className={RARITY_STYLE[rarity].text}>{rarity}</span>
                <span className="text-gray-400">{RARITY_WEIGHT[rarity]}%</span>
              </div>
            ))}
            <p className="text-xs text-gray-500 pt-2">
              Duplicates refund 30–80 coins depending on rarity. Every {PITY_THRESHOLD}th roll without a new companion
              guarantees one.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Collection */}
      <h2 className="text-lg font-semibold mt-8 mb-3">
        Collection <span className="text-sm text-gray-500 font-normal">({unlockedIds.filter((id) => pool.some((c) => c.id === id)).length}/{pool.length})</span>
      </h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {pool.map((character) => {
          const isUnlocked = unlocked.has(character.id)
          const rarity = rarityOf(character.id)
          return (
            <div
              key={character.id}
              className={`relative p-3 rounded-xl border text-center ${
                isUnlocked ? `bg-gray-900 ${RARITY_STYLE[rarity].border}` : "bg-gray-900/40 border-gray-800"
              }`}
            >
              {!isUnlocked && (
                <div className="absolute top-2 right-2 text-gray-500">
                  <Lock className="w-3.5 h-3.5" />
                </div>
              )}
              <Avatar className={`w-14 h-14 mx-auto mb-2 ${isUnlocked ? "" : "grayscale opacity-40"}`}>
                <AvatarImage src={character.avatar} />
                <AvatarFallback>{character.name[0]}</AvatarFallback>
              </Avatar>
              <p className={`text-sm font-medium truncate ${isUnlocked ? "text-white" : "text-gray-500"}`}>
                {isUnlocked ? character.name : "???"}
              </p>
              <p className={`text-[10px] ${RARITY_STYLE[rarity].text}`}>{rarity}</p>
            </div>
          )
        })}
      </div>

      {plan === "Free" && (
        <Card className="bg-gray-900 border-yellow-500/30 text-white mt-6">
          <CardContent className="p-4 flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-gray-300">
              <Crown className="w-4 h-4 inline mr-1.5 text-yellow-400" />
              Premium adds 5 more characters to the gacha pool — including Epics and Legendaries.
            </p>
            <Button size="sm" onClick={onUpgrade} className="bg-gradient-to-r from-purple-600 to-pink-600 hover:opacity-90">
              Upgrade
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
