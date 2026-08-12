"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Coins,
  CreditCard,
  Crown,
  Edit,
  Flame,
  Gamepad2,
  Gift,
  Globe2,
  Lock,
  LogOut,
  Menu,
  Plus,
  Settings,
  Shuffle,
  Target,
  Timer,
  Trash2,
  User,
  Users,
  Zap,
} from "lucide-react"

import CharacterSelection from "@/components/character-selection"
import ChatInterface from "@/components/chat-interface"
import DailyQuests from "@/components/daily-quests"
import FocusTimer from "@/components/focus-timer"
import PremiumFeatures from "@/components/premium-features"
import StreakBanner from "@/components/streak-banner"
import UserProfilePanel from "@/components/user-profile"
import CelebrationOverlay from "@/components/celebration-overlay"
import GachaMachine from "@/components/gacha-machine"
import NextStepNudge from "@/components/next-step-nudge"
import DailyGoalRing from "@/components/daily-goal-ring"
import UserLevelBadge from "@/components/user-level-badge"
import SocialFeed from "@/components/social-feed"

import { ALL_CHARACTERS, getAvailableCharacters, getMaxCompanions } from "@/lib/characters"
import { GACHA_ROLL_COST, coinsForCompletion, rollGacha, type GachaRollResult } from "@/lib/gacha"
import { getPersonaPromptHint, type PersonaId } from "@/lib/personas"
import { humanizeReply } from "@/lib/openai"
import {
  getBondLevelMessage,
  getLevelUpMessage,
  getNextStepNudge,
  getRecoveryMessage,
  getTaskCompletionMessage,
} from "@/lib/character_reactions"
import { generateDailyQuests } from "@/lib/daily-quests"
import { dailyGoalForLevel, userLevelForXp } from "@/lib/leveling"
import { buildCelebrations, type Celebration } from "@/lib/celebrations"
import { fireConfettiAt } from "@/lib/confetti"
import { useSound } from "@/hooks/use-sound"
import { addDaysIso, hoursLeftInDay, normalizeIsoDate, todayIso } from "@/lib/date-utils"
import { rolloverStreak, streakAfterCompletion } from "@/lib/streak"
import { isTodoShownOnDate } from "@/lib/task-dates"
import { createSocialPost, deleteAccount, replacePublicTaskProgress } from "@/lib/social"
import {
  chatHistoryFromStored,
  chatHistoryToSerializable,
  completionSocialIdempotencyKey,
  companionsToBondLevels,
  companionsToCrew,
  dailyQuestsFromRecords,
  dailyQuestsToRecords,
  hydrateCompanions,
  tasksToTodos,
  todosToTaskData,
} from "@/lib/profile-mapping"
import {
  getUserProfile,
  submitFeedback,
  supabase,
  upsertUserProfile,
  type UserProfile as SupabaseUserProfile,
} from "@/lib/supabase"
import type { Character, ChatHistory, ChatMessage, DailyQuest, Difficulty, TaskCategory, Todo } from "@/lib/types"
import { TASK_CATEGORIES, XP_BY_DIFFICULTY } from "@/lib/types"

type View = "dashboard" | "social" | "chat" | "characters" | "gacha" | "premium" | "profile"

function sanitizeSocialText(value: string, maxLength = 240): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength)
}

export default function Dashboard() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const justUpgraded = searchParams.get("upgraded") === "1"
  const profileViewRequested = searchParams.get("view") === "profile"

  const [userId, setUserId] = useState("")
  const [isProfileLoaded, setIsProfileLoaded] = useState(false)
  const [isAuthChecked, setIsAuthChecked] = useState(false)

  const [todos, setTodos] = useState<Todo[]>([])
  const [chatHistories, setChatHistories] = useState<ChatHistory>({})
  const [userCompanions, setUserCompanions] = useState<Character[]>([
    ALL_CHARACTERS[0],
    ALL_CHARACTERS[1],
    ALL_CHARACTERS[2],
  ])
  const [dailyQuests, setDailyQuests] = useState<DailyQuest[]>([])
  const [streakFreezes, setStreakFreezes] = useState(0)
  const [coins, setCoins] = useState(0)
  const [unlockedCharacterIds, setUnlockedCharacterIds] = useState<number[]>([])
  const [rollsSinceNew, setRollsSinceNew] = useState(0)
  const [focusMinutesTotal, setFocusMinutesTotal] = useState(0)
  const [xpToday, setXpToday] = useState(0)
  const [xpTodayDate, setXpTodayDate] = useState(todayIso())
  // Daily goal is frozen for the day (set at day-start from the level then) so a
  // mid-day level-up can't move the target — which would otherwise re-fire the
  // "goal reached" celebration and desync the ring.
  const [dailyGoal, setDailyGoal] = useState(50)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [persona, setPersona] = useState<PersonaId | null>(null)
  const [celebrationQueue, setCelebrationQueue] = useState<(Celebration & { key: number })[]>([])
  // Next-step planning nudge: shown when the user clears their last task of the day.
  // At most one per day (session-scoped) — the goal is one planned task, not nagging.
  const [nudge, setNudge] = useState<{ character: Character; message: string } | null>(null)
  const [lastNudgeDate, setLastNudgeDate] = useState("")
  const [floatingXp, setFloatingXp] = useState<{ id: number; xp: number; coins: number } | null>(null)
  const celebrationKeyRef = useRef(0)

  const [streakCount, setStreakCount] = useState(0)
  const [lastCompletionDate, setLastCompletionDate] = useState<string | null>(null)
  const [totalXP, setTotalXP] = useState(0)
  const [lastTaskCheck, setLastTaskCheck] = useState(todayIso())
  const [lastLogin, setLastLogin] = useState(todayIso())
  const [lastCheckinTime, setLastCheckinTime] = useState(0)
  const [systemMessages, setSystemMessages] = useState<string[]>([])

  const [newTodo, setNewTodo] = useState("")
  const [newTodoCategory, setNewTodoCategory] = useState<TaskCategory>("General")
  const [newTodoDifficulty, setNewTodoDifficulty] = useState<Difficulty>("Easy")
  const [newTodoRecurrence, setNewTodoRecurrence] = useState<"none" | "daily" | "weekly">("none")
  const [newTodoVisibility, setNewTodoVisibility] = useState<"public" | "private">("private")
  const [newTodoAssignedCharacterId, setNewTodoAssignedCharacterId] = useState<number | "">("")
  const [editingTodo, setEditingTodo] = useState<number | null>(null)
  const [taskDay, setTaskDay] = useState<"today" | "tomorrow">("today")

  const [currentView, setCurrentView] = useState<View>("dashboard")
  const [activeCharacter, setActiveCharacter] = useState<Character | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [focusOpen, setFocusOpen] = useState(false)
  const [socialRefreshKey, setSocialRefreshKey] = useState(0)
  const [postingTaskIds, setPostingTaskIds] = useState<Set<number>>(() => new Set())
  const [socialPostStatus, setSocialPostStatus] = useState("")
  const [, forceTick] = useState(0)

  const [userInfo, setUserInfo] = useState({
    username: "User",
    email: "user@example.com",
    plan: "Free" as "Free" | "Premium",
    avatar: "/placeholder.svg?height=40&width=40",
    messageCount: {} as Record<number, number>,
  })

  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const postingTaskIdsRef = useRef(new Set<number>())
  const playSound = useSound(soundEnabled)

  useEffect(() => {
    const t = setInterval(() => forceTick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    setSidebarOpen(typeof window !== "undefined" && window.innerWidth >= 1024)
  }, [])

  useEffect(() => {
    let mounted = true
    ;(async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.user) {
        if (mounted) {
          setIsAuthChecked(true)
          router.replace("/login")
        }
        return
      }
      const uid = session.user.id
      setUserId(uid)
      setUserInfo((p) => ({ ...p, email: session.user.email || p.email }))

      const profile = await getUserProfile(uid)
      if (!profile || !profile.onboarded) {
        router.replace("/onboard")
        return
      }

      const loadedHistory = chatHistoryFromStored(profile.chat_history)
      const loadedTodos = tasksToTodos(profile.tasks)
      const companions = hydrateCompanions(profile, loadedHistory)

      // Legacy tasks predate due dates. Keep them visible in today's list and let
      // the next profile sync persist the migration.
      setTodos(loadedTodos.map((todo) => ({ ...todo, dueDate: todo.dueDate ?? todayIso() })))
      setChatHistories(loadedHistory)
      if (companions.length > 0) setUserCompanions(companions)
      setUserInfo((p) => ({
        ...p,
        username: profile.username || p.username,
        email: profile.email || p.email,
        plan: profile.plan || "Free",
        messageCount: profile.message_count || {},
      }))
      setTotalXP(profile.total_xp || 0)
      setStreakCount(profile.streak_count || 0)
      // Migration: profiles from before last_completion_date approximate it with
      // their last login so an existing streak isn't wiped on first load.
      setLastCompletionDate(
        profile.last_completion_date ??
          ((profile.streak_count || 0) > 0 ? normalizeIsoDate(profile.last_login) : null),
      )
      setStreakFreezes(profile.streak_freezes ?? 1)
      // Starter balance = one free roll; existing profiles without the column get it too.
      setCoins(profile.coins ?? 100)
      // Migration: crew members are always unlocked, so pre-gacha users keep their picks.
      setUnlockedCharacterIds(
        Array.from(new Set([...(profile.unlocked_character_ids ?? []), ...companions.map((c) => c.id)])),
      )
      setRollsSinceNew(profile.gacha_rolls_since_new ?? 0)
      setFocusMinutesTotal(profile.focus_minutes_total || 0)
      setSoundEnabled(profile.sound_enabled ?? true)
      setPersona((profile.persona as PersonaId) ?? null)
      if (profile.xp_today_date === todayIso()) {
        setXpToday(profile.xp_today || 0)
        setXpTodayDate(profile.xp_today_date)
        setDailyGoal(profile.daily_goal ?? dailyGoalForLevel(userLevelForXp(profile.total_xp || 0)))
      } else {
        setXpToday(0)
        setXpTodayDate(todayIso())
        setDailyGoal(dailyGoalForLevel(userLevelForXp(profile.total_xp || 0)))
      }
      setLastTaskCheck(normalizeIsoDate(profile.last_task_check) || todayIso())
      setLastLogin(normalizeIsoDate(profile.last_login) || todayIso())
      setLastCheckinTime(profile.last_checkin_time || 0)
      setDailyQuests(dailyQuestsFromRecords(profile.daily_quests))

      if (mounted) {
        setIsProfileLoaded(true)
        setIsAuthChecked(true)
      }
    })()

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, session) => {
      if (!session?.user) {
        setUserId("")
        setIsProfileLoaded(false)
        setIsAuthChecked(true)
        router.replace("/login")
      }
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [router])

  useEffect(() => {
    if (profileViewRequested && isProfileLoaded) {
      setCurrentView("profile")
    }
  }, [profileViewRequested, isProfileLoaded])

  useEffect(() => {
    if (!isProfileLoaded || currentView !== "profile") return
    if (typeof window === "undefined" || window.location.hash !== "#feedback") return

    const timer = window.setTimeout(() => {
      const feedbackField = document.getElementById("feedback") as HTMLTextAreaElement | null
      if (feedbackField) {
        feedbackField.scrollIntoView({ behavior: "smooth", block: "center" })
        feedbackField.focus()
      }
    }, 0)

    return () => {
      window.clearTimeout(timer)
    }
  }, [currentView, isProfileLoaded])

  useEffect(() => {
    if (justUpgraded && isProfileLoaded) {
      setSystemMessages((p) => [...p, "System: Welcome to Premium! 🎉 All features unlocked."])
    }
  }, [justUpgraded, isProfileLoaded])

  useEffect(() => {
    if (!isProfileLoaded || !userId) return
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = setTimeout(async () => {
      const payload: SupabaseUserProfile = {
        user_id: userId,
        username: userInfo.username,
        email: userInfo.email,
        plan: userInfo.plan,
        total_xp: totalXP,
        streak_count: streakCount,
        crew: companionsToCrew(userCompanions),
        bond_levels: companionsToBondLevels(userCompanions),
        chat_history: chatHistoryToSerializable(chatHistories),
        tasks: todosToTaskData(todos),
        last_task_check: lastTaskCheck,
        message_count: userInfo.messageCount,
        last_login: lastLogin,
        last_completion_date: lastCompletionDate,
        last_checkin_time: lastCheckinTime,
        daily_quests: dailyQuestsToRecords(dailyQuests),
        streak_freezes: streakFreezes,
        coins,
        unlocked_character_ids: unlockedCharacterIds,
        gacha_rolls_since_new: rollsSinceNew,
        focus_minutes_total: focusMinutesTotal,
        xp_today: xpToday,
        xp_today_date: xpTodayDate,
        daily_goal: dailyGoal,
        sound_enabled: soundEnabled,
        persona: persona,
        onboarded: true,
      }
      const ok = await upsertUserProfile(payload)
      if (!ok) setSystemMessages((p) => [...p, "System: Failed to sync to Supabase."])
    }, 800)
    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    }
  }, [
    isProfileLoaded, userId, userInfo, totalXP, streakCount, lastCompletionDate, userCompanions,
    chatHistories, todos, lastTaskCheck, lastLogin, lastCheckinTime, dailyQuests,
    streakFreezes, coins, unlockedCharacterIds, rollsSinceNew,
    focusMinutesTotal, xpToday, xpTodayDate, dailyGoal, soundEnabled, persona,
  ])

  useEffect(() => {
    if (!isProfileLoaded || !userId) return
    const timer = window.setTimeout(() => {
      const publicTasks = todos
        .filter((todo) => todo.visibility === "public")
        .map((todo) => ({
          taskId: String(todo.id),
          taskName: sanitizeSocialText(todo.text),
          category: todo.category,
          status: todo.completed ? ("completed" as const) : ("pending" as const),
          xp: todo.xp,
          dueDate: todo.dueDate ?? null,
          completedAt: todo.completedAt ?? null,
        }))
      void replacePublicTaskProgress(sanitizeSocialText(userInfo.username, 80), publicTasks).catch(() => {
        // Social progress is best-effort and must never block task completion or profile persistence.
      })
    }, 700)

    return () => window.clearTimeout(timer)
  }, [isProfileLoaded, userId, todos, userInfo.username])

  useEffect(() => {
    if (!isProfileLoaded) return
    const today = todayIso()
    if (lastLogin === today) {
      if (dailyQuests.length === 0 && userCompanions.length > 0) {
        setDailyQuests(generateDailyQuests(today, userCompanions))
      } else if (dailyQuests.length > 0 && dailyQuests[0].date !== today) {
        setDailyQuests(generateDailyQuests(today, userCompanions))
      }
      return
    }
    const roll = rolloverStreak({ streakCount, streakFreezes, lastCompletionDate, today })
    if (roll.freezeUsed) {
      setStreakFreezes(roll.streakFreezes)
      setLastCompletionDate(roll.lastCompletionDate)
      setSystemMessages((p) => [...p, `System: Streak Freeze used — your ${streakCount}-day streak is safe. (${roll.streakFreezes} left)`])
    } else if (roll.streakReset) {
      setStreakCount(0)
      // Recovery, not guilt: the companion lowers re-entry friction after a missed day.
      const reactor = userCompanions[0]
      setSystemMessages((p) => [
        ...p,
        reactor ? `${reactor.name}: ${getRecoveryMessage(reactor)}` : "System: Today's a fresh start 🌱",
      ])
    }
    setTodos((prev) =>
      prev.map((t) =>
        t.recurrence && t.recurrence !== "none" && t.completed
          ? {
              ...t,
              completed: false,
              completedAt: undefined,
              socialPostId: undefined,
              dueDate:
                t.recurrence === "weekly"
                  ? addDaysIso(t.dueDate ?? today, 7)
                  : today,
            }
          : t,
      ),
    )
    setXpToday(0)
    setXpTodayDate(today)
    setDailyGoal(dailyGoalForLevel(userLevelForXp(totalXP)))
    setDailyQuests(generateDailyQuests(today, userCompanions))
    setLastLogin(today)
  }, [isProfileLoaded, userCompanions])

  // Note: the old missed-tasks punishment (bond decay + guilt messages) was removed —
  // recovery after a missed day is handled by getRecoveryMessage in the rollover effect.
  useEffect(() => {
    if (!isProfileLoaded) return
    const today = todayIso()
    if (lastTaskCheck === today) return
    setLastTaskCheck(today)
  }, [isProfileLoaded, lastTaskCheck])

  const today = todayIso()
  const tomorrow = addDaysIso(today, 1)
  const selectedTaskDate = taskDay === "today" ? today : tomorrow
  const todayTodos = todos.filter((todo) => isTodoShownOnDate(todo, today, today))
  const visibleTodos = todos.filter((todo) => isTodoShownOnDate(todo, selectedTaskDate, today))
  const completedTodos = todos.filter((todo) => todo.completed).length
  const completedVisibleTodos = visibleTodos.filter((todo) => todo.completed).length
  const completedToday = useMemo(
    () =>
      todos.filter((t) => t.completed && t.completedAt && t.completedAt.slice(0, 10) === todayIso()).length +
      dailyQuests.filter((q) => q.completed).length,
    [todos, dailyQuests],
  )
  const xpMultiplier = streakCount >= 3 ? Math.min(1 + streakCount / 10, 3) : 1
  const hoursLeft = hoursLeftInDay()
  const availableCharacters = getAvailableCharacters(userInfo.plan)
  const maxCompanions = getMaxCompanions(userInfo.plan)
  const personaHint = getPersonaPromptHint(persona)

  const generateAITaskMessage = async (character: Character, taskText: string, category: string): Promise<string> => {
    // Rotate through different reaction angles + a random seed so the same task doesn't
    // produce the same canned-sounding line every time.
    const angles = [
      "Celebrate the win with genuine excitement.",
      "Tease them playfully before congratulating.",
      "Tie it back to their bigger goals or growth.",
      "Be proud like a mentor and hint at what's next.",
      "React with surprise and high energy.",
      "Keep it short, punchy and full of personality.",
      "Acknowledge the effort it took, not just the result.",
      "Crack a small joke related to the task.",
    ]
    const angle = angles[Math.floor(Math.random() * angles.length)]
    const personaLine = personaHint ? `\n\n${personaHint}` : ""
    const prompt = `${character.prompt}\n\nThe user "${userInfo.username}" just completed this specific task: "${taskText}" (Category: ${category}). React in your characteristic style. ${angle} Make it personal and specific to THIS task — mention what they actually did ("${taskText}") and why finishing it matters, don't give a generic "good job". Write 2–4 sentences (roughly 40–80 words). Vary your wording, opening, and emojis — never reuse a phrasing you've used before.${personaLine}\n\nWrite like a real person sending a casual text message. Do NOT use any markdown formatting: no asterisks, no bold, no italics, no bullet points, and no dashes for lists. Never use em dashes (—) or en dashes (–); use commas or separate sentences instead. Use plain sentences and emojis only. (seed: ${Math.random().toString(36).slice(2, 8)})`
    try {
      const r = await fetch("/api/openai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "system", content: prompt }], max_tokens: 220, temperature: 1 }),
      })
      const data = await r.json()
      return (
        humanizeReply(data.choices?.[0]?.message?.content || "") ||
        getTaskCompletionMessage(character, {
          task_id: "0", name: taskText, category: category as TaskCategory,
          xp_value: 10, status: "completed", created_at: new Date().toISOString(),
        })
      )
    } catch {
      return getTaskCompletionMessage(character, {
        task_id: "0", name: taskText, category: category as TaskCategory,
        xp_value: 10, status: "completed", created_at: new Date().toISOString(),
      })
    }
  }

  const generateAINudgeMessage = async (character: Character, taskText: string): Promise<string> => {
    const personaLine = personaHint ? `\n\n${personaHint}` : ""
    const prompt = `${character.prompt}\n\nThe user "${userInfo.username}" just completed their final task of the day ("${taskText}"). Briefly acknowledge they're done for today, then ask what the ONE thing they want to get done tomorrow is — they can add it right now. 1–2 sentences, under 40 words, in your characteristic style.${personaLine}\n\nWrite like a real person sending a casual text message. Do NOT use any markdown formatting: no asterisks, no bold, no italics, no bullet points, and no dashes for lists. Never use em dashes (—) or en dashes (–); use commas or separate sentences instead. Use plain sentences and emojis only.`
    try {
      const r = await fetch("/api/openai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "system", content: prompt }], max_tokens: 120, temperature: 1 }),
      })
      const data = await r.json()
      return humanizeReply(data.choices?.[0]?.message?.content || "") || getNextStepNudge(character)
    } catch {
      return getNextStepNudge(character)
    }
  }

  const handleTaskCompleted = async (
    taskText: string,
    category: string,
    xpGained: number,
    primaryCharacter?: Character,
    completedTodoId?: number,
  ) => {
    const today = todayIso()

    const oldTotalXp = totalXP
    const newTotalXp = totalXP + xpGained
    setTotalXP(newTotalXp)
    setCoins((c) => c + coinsForCompletion(xpGained))

    const oldStreak = streakCount
    const bumpedStreak = streakAfterCompletion(streakCount, lastCompletionDate, today)
    const newStreak = bumpedStreak ?? streakCount
    if (bumpedStreak !== null) setStreakCount(bumpedStreak)
    setLastCompletionDate(today)
    setLastLogin(today)

    const oldXpToday = xpTodayDate === today ? xpToday : 0
    const newXpToday = oldXpToday + xpGained
    setXpToday(newXpToday)
    setXpTodayDate(today)

    // Single reactor: exactly one companion owns each completion. Reactions stay
    // personal (and cheap) instead of the whole crew piling on.
    const reactor = primaryCharacter ?? userCompanions[0]
    const reactors = reactor ? [reactor] : []
    const reactorIds = new Set(reactors.map((r) => r.id))
    const messages = await Promise.all(
      reactors.map(async (c) => ({ c, msg: await generateAITaskMessage(c, taskText, category) })),
    )

    const newSystemMessages: string[] = []
    const chatUpdates: { characterId: number; aiMsg: string }[] = []
    const characterLevelUps: { character: Character; level: number }[] = []
    const bondLevelUps: { character: Character; level: number }[] = []

    const updatedCompanions = userCompanions.map((c) => {
      if (!reactorIds.has(c.id)) return c
      const newTasksCompleted = c.tasksCompleted + 1
      const newXP = c.xp + Math.floor(xpGained / 3)
      const newLevel = Math.floor(newXP / 100) + 1
      const leveledUp = newLevel > c.level
      const newBond = Math.min(c.bondLevel + 0.1, c.maxBond)
      const bondLeveled = Math.floor(newBond) > Math.floor(c.bondLevel)

      const updated = {
        ...c,
        xp: newXP,
        level: newLevel,
        tasksCompleted: newTasksCompleted,
        bondLevel: newBond,
        lastMessage: c.lastMessage,
      }

      const aiMsg = messages.find((m) => m.c.id === c.id)?.msg
      if (aiMsg) {
        newSystemMessages.push(`${c.name}: ${aiMsg}`)
        chatUpdates.push({ characterId: c.id, aiMsg })
        updated.lastMessage = aiMsg
      }
      if (leveledUp) {
        newSystemMessages.push(`${c.name}: ${getLevelUpMessage(c, newLevel)}`)
        characterLevelUps.push({ character: updated, level: newLevel })
      }
      if (bondLeveled) {
        newSystemMessages.push(`${c.name}: ${getBondLevelMessage(c, Math.floor(newBond))}`)
        bondLevelUps.push({ character: updated, level: Math.floor(newBond) })
      }

      return updated
    })

    setUserCompanions(updatedCompanions)

    if (newSystemMessages.length > 0) {
      setSystemMessages((p) => [...p, ...newSystemMessages])
    }
    if (chatUpdates.length > 0) {
      const stamp = Date.now()
      setChatHistories((prev) => {
        const next = { ...prev }
        chatUpdates.forEach(({ characterId, aiMsg }, i) => {
          next[characterId] = [
            ...(next[characterId] || []),
            { id: stamp + characterId + i * 2, text: `Completed: ${taskText}`, sender: "user" as const, timestamp: new Date(), type: "system" as const },
            { id: stamp + characterId + i * 2 + 1, text: aiMsg, sender: "character" as const, timestamp: new Date(), type: "text" as const },
          ].slice(-20)
        })
        return next
      })
    }

    const focusCharacter = primaryCharacter || reactors[0] || userCompanions[0]
    const celebrations = buildCelebrations({
      xpGained,
      oldTotalXp,
      newTotalXp,
      oldStreak,
      newStreak,
      oldXpToday,
      newXpToday,
      dailyGoal,
      focusCharacter,
      characterLevelUps,
      bondLevelUps,
    })
    if (celebrations.length > 0) {
      setCelebrationQueue((prev) => [
        ...prev,
        ...celebrations.map((c) => ({ ...c, key: ++celebrationKeyRef.current })),
      ])
    }

    // Planning nudge: when this completion cleared the last open task of the day, the
    // companion asks for tomorrow's one thing (once per day). `todos` here is the
    // pre-completion snapshot, so the just-completed todo is excluded by id.
    const completedTodo = completedTodoId ? todos.find((todo) => todo.id === completedTodoId) : undefined
    const completedTodaysTask = !completedTodo || isTodoShownOnDate(completedTodo, today, today)
    const remaining = todos.filter(
      (todo) => isTodoShownOnDate(todo, today, today) && !todo.completed && todo.id !== completedTodoId,
    ).length
    if (completedTodaysTask && remaining === 0 && reactor && lastNudgeDate !== today) {
      setLastNudgeDate(today)
      generateAINudgeMessage(reactor, taskText).then((msg) =>
        setNudge({ character: reactor, message: msg }),
      )
    }
  }

  // One-tap creation of tomorrow's task from the nudge. Tagged `createdVia: "nudge"` so
  // the planning-loop metric (supabase/metrics.sql) can tell nudged from organic planning.
  const planTomorrowTask = (text: string) => {
    if (!nudge) return
    const character = nudge.character
    const nudgeMessage = nudge.message
    setTodos((prev) => [
      ...prev,
      {
        id: Date.now(),
        text,
        completed: false,
        xp: XP_BY_DIFFICULTY.Easy,
        category: "General",
        difficulty: "Easy",
        assignedCharacterId: character.id,
        recurrence: "none",
        dueDate: addDaysIso(todayIso(), 1),
        createdAt: new Date().toISOString(),
        createdVia: "nudge",
        visibility: "private",
      },
    ])
    const stamp = Date.now()
    setChatHistories((prev) => ({
      ...prev,
      [character.id]: [
        ...(prev[character.id] || []),
        { id: stamp, text: nudgeMessage, sender: "character" as const, timestamp: new Date(), type: "text" as const },
        { id: stamp + 1, text: `Planned for tomorrow: ${text}`, sender: "user" as const, timestamp: new Date(), type: "system" as const },
      ].slice(-20),
    }))
    playSound("pop")
    setNudge(null)
  }

  const toggleTodo = async (id: number, checkboxEl?: HTMLElement | null) => {
    const todo = todos.find((t) => t.id === id)
    if (!todo || todo.completed) return
    setTodos((prev) =>
      prev.map((t) => (t.id === id ? { ...t, completed: true, completedAt: new Date().toISOString() } : t)),
    )
    const xpGained = Math.floor(todo.xp * xpMultiplier)
    fireConfettiAt(checkboxEl ?? null)
    playSound("pop")
    setFloatingXp({ id, xp: xpGained, coins: coinsForCompletion(xpGained) })
    setTimeout(() => setFloatingXp((cur) => (cur?.id === id ? null : cur)), 3000)
    const assigned = todo.assignedCharacterId
      ? userCompanions.find((c) => c.id === todo.assignedCharacterId)
      : undefined
    await handleTaskCompleted(todo.text, todo.category, xpGained, assigned, todo.id)
  }

  const postCompletedTodo = async (todo: Todo) => {
    if (!todo.completed || todo.socialPostId || postingTaskIdsRef.current.has(todo.id)) return

    postingTaskIdsRef.current.add(todo.id)
    setPostingTaskIds(new Set(postingTaskIdsRef.current))
    setSocialPostStatus(`Posting ${sanitizeSocialText(todo.text, 80)} to the social feed.`)
    const completionAt = todo.completedAt ?? new Date().toISOString()
    setTodos((prev) =>
      prev.map((item) =>
        item.id === todo.id ? { ...item, completedAt: completionAt, visibility: "public" } : item,
      ),
    )

    try {
      const taskName = sanitizeSocialText(todo.text)
      const post = await createSocialPost({
        idempotencyKey: completionSocialIdempotencyKey(todo, completionAt),
        username: sanitizeSocialText(userInfo.username, 80),
        body: sanitizeSocialText(`Completed: ${taskName}`),
        visibility: "public",
        kind: "completion",
        taskSnapshot: {
          taskId: String(todo.id),
          name: taskName,
          category: todo.category,
          status: "completed",
          xp: todo.xp,
          completedAt: completionAt,
        },
        category: todo.category,
        xp: todo.xp,
        streak: streakCount,
      })
      setTodos((prev) =>
        prev.map((item) =>
          item.id === todo.id ? { ...item, visibility: "public", socialPostId: post.id } : item,
        ),
      )
      setSocialRefreshKey((key) => key + 1)
      setSocialPostStatus(`${taskName} was posted successfully.`)
    } catch {
      setSocialPostStatus("The task is now public, but the social post failed. Try posting again.")
      setSystemMessages((messages) => [
        ...messages,
        "System: The task is public, but the social post failed. Try Post to Social again.",
      ])
    } finally {
      postingTaskIdsRef.current.delete(todo.id)
      setPostingTaskIds(new Set(postingTaskIdsRef.current))
    }
  }

  const addTodo = () => {
    if (!newTodo.trim() || userCompanions.length === 0) return
    // Companion is optional — fall back to the first companion when none is picked.
    const assignedId =
      newTodoAssignedCharacterId === "" ? userCompanions[0].id : (newTodoAssignedCharacterId as number)
    setTodos((prev) => [
      ...prev,
      {
        id: Date.now(),
        text: newTodo.trim(),
        completed: false,
        xp: XP_BY_DIFFICULTY[newTodoDifficulty],
        category: newTodoCategory,
        difficulty: newTodoDifficulty,
        assignedCharacterId: assignedId,
        recurrence: newTodoRecurrence,
        dueDate: selectedTaskDate,
        createdAt: new Date().toISOString(),
        visibility: newTodoVisibility,
      },
    ])
    // Keep category / difficulty / recurrence / companion so adding several tasks in a row
    // doesn't force re-selecting everything each time.
    setNewTodo("")
  }

  const deleteTodo = (id: number) => setTodos((prev) => prev.filter((t) => t.id !== id))
  const updateTodo = (id: number, updates: Partial<Todo>) => {
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, ...updates } : t)))
    setEditingTodo(null)
  }

  const addDailyQuest = (text: string, category: TaskCategory) => {
    const trimmed = text.trim()
    if (!trimmed || userCompanions.length === 0) return
    const today = todayIso()
    const character = userCompanions[Math.floor(Math.random() * userCompanions.length)]
    setDailyQuests((prev) => [
      ...prev,
      {
        id: `custom-${today}-${Date.now()}`,
        date: today,
        text: trimmed,
        category,
        xp: 10,
        characterId: character.id,
        completed: false,
        custom: true,
      },
    ])
  }

  const updateDailyQuestText = (id: string, text: string) => {
    setDailyQuests((prev) => prev.map((q) => (q.id === id ? { ...q, text } : q)))
  }

  const removeDailyQuest = (id: string) => {
    // Generated quests are only hidden — their record must survive the day so the
    // seeding effect doesn't immediately regenerate them. Custom quests just go.
    setDailyQuests((prev) =>
      prev
        .map((q) => (q.id === id ? (q.custom ? null : { ...q, hidden: true }) : q))
        .filter((q): q is DailyQuest => q !== null),
    )
  }

  const completeDailyQuest = async (quest: DailyQuest) => {
    setDailyQuests((prev) => prev.map((q) => (q.id === quest.id ? { ...q, completed: true } : q)))
    const xp = Math.floor(quest.xp * xpMultiplier)
    fireConfettiAt(typeof document !== "undefined" ? document.getElementById(`quest-${quest.id}`) : null)
    playSound("pop")
    const character = userCompanions.find((c) => c.id === quest.characterId)
    await handleTaskCompleted(quest.text, quest.category, xp, character)
  }

  const handleFocusComplete = async ({ minutes, xp, taskId, characterId }: { minutes: number; xp: number; taskId?: number; characterId?: number }) => {
    setFocusMinutesTotal((m) => m + minutes)
    const character = characterId ? userCompanions.find((c) => c.id === characterId) : undefined
    const linkedTask = taskId ? todos.find((t) => t.id === taskId) : undefined
    const label = linkedTask ? linkedTask.text : `${minutes}-min focus session`
    await handleTaskCompleted(label, linkedTask?.category || "Work", Math.floor(xp * xpMultiplier), character)
  }

  const useStreakFreezeNow = () => {
    if (streakFreezes <= 0) return
    setStreakFreezes((n) => n - 1)
    // Mark today as covered so tomorrow's first completion continues the chain.
    setLastCompletionDate(todayIso())
    setSystemMessages((p) => [...p, `System: Streak Freeze used — streak safe for today.`])
    if (completedToday === 0) setStreakCount((p) => Math.max(p, 1))
  }

  const openCharacterChat = (character: Character) => {
    if (userInfo.plan === "Free") {
      const daily = userInfo.messageCount[character.id] || 0
      if (daily >= 20) {
        setSystemMessages((p) => [...p, `System: Daily message limit reached for ${character.name}. Upgrade for unlimited.`])
        return
      }
    }
    setActiveCharacter(character)
    setCurrentView("chat")
  }

  const backToDashboard = () => {
    setCurrentView("dashboard")
    setActiveCharacter(null)
  }

  // Spends the coins and resolves one gacha roll; the GachaMachine component owns
  // the reveal animation. Duplicates refund immediately, new pulls reset the pity counter.
  const doGachaRoll = (): GachaRollResult | null => {
    if (coins < GACHA_ROLL_COST) return null
    const result = rollGacha({
      poolIds: availableCharacters.map((c) => c.id),
      unlockedIds: unlockedCharacterIds,
      rollsSinceNew,
    })
    if (!result) return null
    setCoins((c) => c - GACHA_ROLL_COST + result.refund)
    if (result.isNew) {
      setUnlockedCharacterIds((ids) => [...ids, result.characterId])
      setRollsSinceNew(0)
      const character = ALL_CHARACTERS.find((c) => c.id === result.characterId)
      if (character) {
        setSystemMessages((p) => [...p, `System: ${character.name} joined your collection! ✨ (${result.rarity})`])
      }
    } else {
      setRollsSinceNew((n) => n + 1)
    }
    playSound("pop")
    return result
  }

  const addToCrewFromGacha = (characterId: number) => {
    if (userCompanions.length >= maxCompanions) return
    if (userCompanions.some((c) => c.id === characterId)) return
    const base = ALL_CHARACTERS.find((c) => c.id === characterId)
    if (!base) return
    setUserCompanions((prev) => [...prev, { ...base }])
    setSystemMessages((p) => [...p, `System: ${base.name} joined your crew! 💜`])
  }

  const selectCompanions = (next: Character[]) => {
    if (next.length > maxCompanions) {
      setSystemMessages((p) => [...p, `System: ${userInfo.plan} plan allows up to ${maxCompanions} companions.`])
      return
    }
    setUserCompanions(next)
    setCurrentView("dashboard")
  }

  const updateChatHistory = (characterId: number, messages: ChatMessage[]) => {
    setChatHistories((prev) => ({ ...prev, [characterId]: messages.slice(-20) }))
    const lastChar = messages.filter((m) => m.sender === "character").pop()
    if (lastChar) {
      setUserCompanions((prev) =>
        prev.map((c) => (c.id === characterId ? { ...c, lastMessage: lastChar.text } : c)),
      )
    }
    if (userInfo.plan === "Free") {
      const userMsgs = messages.filter((m) => m.sender === "user").length
      setUserInfo((p) => ({ ...p, messageCount: { ...p.messageCount, [characterId]: userMsgs } }))
    }
  }

  const updateBondLevel = (characterId: number, increment: number) => {
    setUserCompanions((prev) =>
      prev.map((c) => (c.id === characterId ? { ...c, bondLevel: Math.min(c.bondLevel + increment, c.maxBond) } : c)),
    )
  }

  const handleLogout = async () => {
    await supabase.auth.signOut()
    router.replace("/login")
  }

  const handleUpgrade = () => {
    router.push("/pricing")
  }

  const handleCancelPremium = () => {
    setUserInfo((p) => ({ ...p, plan: "Free" }))
    if (userCompanions.length > 3) setUserCompanions((p) => p.slice(0, 3))
  }

  const handleDeleteAccount = async () => {
    setSocialPostStatus("Deleting your account and data.")
    try {
      await deleteAccount()
      await supabase.auth.signOut()
      router.replace("/login")
    } catch (error) {
      const message = error instanceof Error ? error.message : "Account deletion failed. Please try again."
      setSocialPostStatus(message)
      setSystemMessages((messages) => [...messages, `System: ${message}`])
    }
  }

  const updateUsername = (name: string) => setUserInfo((p) => ({ ...p, username: name }))
  const truncate = (s: string, n = 30) => (s.length > n ? s.substring(0, n) + "..." : s)

  if (!isAuthChecked) return <div className="min-h-screen bg-gray-950 text-white p-6">Checking session...</div>
  if (!isProfileLoaded) return <div className="min-h-screen bg-gray-950 text-white p-6">Loading your workspace...</div>

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      {systemMessages.length > 0 && (
        <div className="fixed top-4 right-4 z-50 space-y-2 max-w-xs sm:max-w-sm">
          {systemMessages.slice(-5).map((message, index) => {
            const parts = message.split(": ")
            const characterName = parts[0]
            const messageText = parts.slice(1).join(": ")
            const character = [...ALL_CHARACTERS, ...userCompanions].find((c) => c.name === characterName)
            // slice(-5) starts at this offset; without the Math.max guard realIdx goes
            // negative when there are fewer than 5 messages and the × button can't match.
            const realIdx = Math.max(0, systemMessages.length - 5) + index
            return (
              <div
                key={realIdx}
                className="bg-gray-900 border border-purple-500/30 text-white p-3 rounded-lg shadow-lg flex items-start gap-3"
              >
                {character && (
                  <Avatar className="w-9 h-9 mt-0.5">
                    <AvatarImage src={character.avatar} />
                    <AvatarFallback className="text-sm">{character.name[0]}</AvatarFallback>
                  </Avatar>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-purple-300">{characterName}</p>
                  <p className="text-sm">{messageText}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSystemMessages((prev) => prev.filter((_, i) => i !== realIdx))}
                  className="h-6 w-6 p-0 text-gray-400 hover:bg-gray-800 flex-shrink-0"
                >
                  ×
                </Button>
              </div>
            )
          })}
        </div>
      )}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {socialPostStatus}
      </p>

      {sidebarOpen && (
        <div onClick={() => setSidebarOpen(false)} className="fixed inset-0 z-10 bg-black/60 lg:hidden" />
      )}

      <aside
        className={`fixed left-0 top-0 h-full bg-gray-900 border-r border-gray-800 p-4 transition-transform duration-300 z-20 w-64 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        <div className="flex items-center gap-2 mb-6 cursor-pointer" onClick={backToDashboard}>
          <img src="/logo.png" alt="" className="w-8 h-8 rounded-lg object-cover" />
          <span className="text-lg font-bold">TaskTomo</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => { e.stopPropagation(); setSidebarOpen(false) }}
            className="ml-auto p-1 lg:hidden"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
        </div>

        <nav className="space-y-1 mb-6">
          <Button
            variant="ghost"
            className={`w-full justify-start ${currentView === "social" ? "bg-gray-800" : ""}`}
            onClick={() => {
              setCurrentView("social")
              setActiveCharacter(null)
            }}
            aria-current={currentView === "social" ? "page" : undefined}
          >
            <Users className="w-4 h-4 mr-2" /> Feed
          </Button>
          <Button variant="ghost" className={`w-full justify-start ${currentView === "dashboard" ? "bg-gray-800" : ""}`} onClick={backToDashboard}>
            <Target className="w-4 h-4 mr-2" /> Dashboard
          </Button>
          <Button variant="ghost" className="w-full justify-start" onClick={() => setFocusOpen(true)}>
            <Timer className="w-4 h-4 mr-2" /> Focus timer
          </Button>
          <Button variant="ghost" className={`w-full justify-start ${currentView === "characters" ? "bg-gray-800" : ""}`} onClick={() => setCurrentView("characters")}>
            <Gamepad2 className="w-4 h-4 mr-2" /> Characters
          </Button>
          <Button variant="ghost" className={`w-full justify-start ${currentView === "gacha" ? "bg-gray-800" : ""}`} onClick={() => setCurrentView("gacha")}>
            <Gift className="w-4 h-4 mr-2" /> Gacha
            <span className="ml-auto flex items-center gap-1 text-xs text-yellow-300">
              <Coins className="w-3 h-3" /> {coins}
            </span>
          </Button>
          <Button variant="ghost" className={`w-full justify-start ${currentView === "premium" ? "bg-gray-800" : ""}`} onClick={() => setCurrentView("premium")}>
            <Crown className="w-4 h-4 mr-2" /> Premium
          </Button>
        </nav>

        <div className="mb-6 overflow-y-auto" style={{ maxHeight: "calc(100vh - 360px)" }}>
          <h3 className="text-xs uppercase tracking-wide text-gray-500 mb-2 px-2">My crew</h3>
          <div className="space-y-2">
            {userCompanions.map((character) => (
              <button
                key={character.id}
                onClick={() => openCharacterChat(character)}
                className={`w-full text-left p-3 rounded-lg transition-colors ${
                  activeCharacter?.id === character.id ? "bg-gray-800" : "bg-gray-800/40 hover:bg-gray-800"
                }`}
              >
                <div className="flex items-center gap-2 mb-2">
                  <Avatar className="w-9 h-9">
                    <AvatarImage src={character.avatar} />
                    <AvatarFallback>{character.name[0]}</AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1">
                      <span className="text-sm font-medium">{character.name}</span>
                      <Badge variant="outline" className="text-[10px] px-1 py-0 text-purple-200 border-purple-500/50 bg-purple-500/10">L{character.level}</Badge>
                    </div>
                    <p className="text-[10px] text-gray-500 truncate">{character.personality}</p>
                  </div>
                </div>
                <div className="flex justify-between text-[10px] text-gray-400 mb-1">
                  <span>Bond {Math.floor(character.bondLevel)}/{character.maxBond}</span>
                  <span>{character.tasksCompleted} tasks</span>
                </div>
                <Progress value={(character.bondLevel / character.maxBond) * 100} className="h-1 bg-purple-950/50 [&>div]:bg-purple-500" />
                {character.lastMessage && (
                  <p className="text-[11px] text-gray-500 italic mt-2 truncate">"{truncate(character.lastMessage)}"</p>
                )}
              </button>
            ))}
          </div>
        </div>

        {userInfo.plan === "Free" && (
          <div className="absolute bottom-4 left-4 right-4">
            <Button onClick={handleUpgrade} className="w-full bg-gradient-to-r from-purple-600 to-pink-600 hover:opacity-90">
              <Crown className="w-4 h-4 mr-2" /> Upgrade to Premium
            </Button>
          </div>
        )}
      </aside>

      {!sidebarOpen && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSidebarOpen(true)}
          className="fixed top-3 left-3 z-10 p-2 lg:hidden bg-gray-900 border border-gray-800 hover:bg-gray-800"
        >
          <Menu className="w-5 h-5" />
        </Button>
      )}

      <div className="lg:ml-64 transition-all duration-300">
        {currentView === "dashboard" ? (
          <div className="p-4 sm:p-6 max-w-6xl mx-auto pt-14 lg:pt-6 lg:h-screen lg:flex lg:flex-col lg:overflow-hidden">
            <div className="flex items-center justify-between mb-4 gap-3">
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-bold truncate">Welcome back, {userInfo.username}</h1>
                <p className="text-sm text-gray-400">Let's make today count.</p>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <div className="hidden sm:block">
                  <UserLevelBadge totalXp={totalXP} />
                </div>
                <button
                  onClick={() => setCurrentView("gacha")}
                  title="Companion Gacha"
                  className="flex items-center gap-1.5 px-2.5 h-8 rounded-full border border-yellow-500/40 bg-yellow-500/10 text-yellow-300 text-sm font-medium hover:bg-yellow-500/20 transition-colors"
                >
                  <Coins className="w-4 h-4" /> {coins}
                </button>
                <Button
                  onClick={() => setFocusOpen(true)}
                  variant="outline"
                  size="sm"
                  className="hidden sm:inline-flex border-purple-500/40 bg-transparent text-white hover:bg-purple-500/10"
                >
                  <Timer className="w-4 h-4 mr-1" /> Focus
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" className="relative h-10 w-10 rounded-full">
                      <Avatar>
                        <AvatarImage src={userInfo.avatar} />
                        <AvatarFallback><User className="w-4 h-4" /></AvatarFallback>
                      </Avatar>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-56 bg-gray-900 border-gray-800 text-white" align="end">
                    <DropdownMenuLabel>
                      <p className="text-sm font-medium truncate">{userInfo.username}</p>
                      <p className="text-xs text-gray-400 truncate">{userInfo.email}</p>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator className="bg-gray-800" />
                    <DropdownMenuItem onClick={() => setCurrentView("profile")}>
                      <Settings className="mr-2 h-4 w-4" /> Profile
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setCurrentView("premium")}>
                      <Crown className="mr-2 h-4 w-4" /> Plan: {userInfo.plan}
                    </DropdownMenuItem>
                    {userInfo.plan === "Free" && (
                      <DropdownMenuItem onClick={handleUpgrade}>
                        <CreditCard className="mr-2 h-4 w-4" /> Upgrade
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator className="bg-gray-800" />
                    <DropdownMenuItem onClick={handleLogout}>
                      <LogOut className="mr-2 h-4 w-4" /> Log out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            <div className="flex-shrink-0">
              <StreakBanner
                streakCount={streakCount}
                completedToday={completedToday}
                streakFreezes={streakFreezes}
                plan={userInfo.plan}
                onUseFreeze={useStreakFreezeNow}
                hoursLeftInDay={Math.ceil(hoursLeft)}
              />
            </div>

            {nudge && (
              <NextStepNudge
                character={nudge.character}
                message={nudge.message}
                onPlan={planTomorrowTask}
                onDismiss={() => setNudge(null)}
              />
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-4 flex-shrink-0">
              <Stat icon={<Zap className="w-5 h-5 text-purple-400" />} label="Total XP" value={totalXP.toString()} hint={xpMultiplier > 1 ? `${xpMultiplier.toFixed(1)}× streak bonus` : undefined} accent="purple" />
              <Stat icon={<Flame className="w-5 h-5 text-orange-400" />} label="Streak" value={`${streakCount}d`} hint={streakCount >= 3 ? "Bonus active" : streakCount === 0 ? "Start one today" : "Keep going"} accent="orange" />
              <Stat icon={<CheckCircle2 className="w-5 h-5 text-green-400" />} label="Tasks" value={`${completedTodos}/${todos.length}`} hint={completedToday > 0 ? `${completedToday} done today` : "Nothing done yet"} accent="green" />
              <Stat icon={<Timer className="w-5 h-5 text-blue-400" />} label="Focus" value={`${focusMinutesTotal}m`} hint="Lifetime focused" accent="blue" />
            </div>

            <div className="grid lg:grid-cols-2 gap-6 items-stretch lg:flex-1 lg:min-h-0">
              {/* Left: daily goal + quests */}
              <div className="space-y-4 order-2 lg:order-1 lg:overflow-y-auto lg:min-h-0 pr-1">
                <DailyGoalRing
                  xpToday={xpToday}
                  goal={dailyGoal}
                  level={userLevelForXp(totalXP)}
                />
                <DailyQuests
                  quests={dailyQuests}
                  companions={userCompanions}
                  onComplete={completeDailyQuest}
                  onAdd={addDailyQuest}
                  onUpdateText={updateDailyQuestText}
                  onRemove={removeDailyQuest}
                />
              </div>

              {/* Right: today/tomorrow tasks */}
              <div className="order-1 lg:order-2 lg:min-h-0 lg:h-full">
                <Card className="bg-gray-900 border-gray-800 text-white flex flex-col lg:h-full">
                  <CardHeader className="pb-3 flex-shrink-0">
                    <CardTitle className="flex items-center justify-between text-base text-white">
                      <span>{taskDay === "today" ? "Today's tasks" : "Tomorrow's tasks"}</span>
                      <div className="flex items-center gap-1">
                        <Badge variant="secondary" className="bg-gray-800 text-white mr-1">
                          {completedVisibleTodos}/{visibleTodos.length}
                        </Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setTaskDay((day) => (day === "today" ? "tomorrow" : "today"))}
                          aria-label={taskDay === "today" ? "Show tomorrow's tasks" : "Show today's tasks"}
                          title={taskDay === "today" ? "Tomorrow" : "Today"}
                          className="h-7 w-7 p-0 text-gray-300 disabled:opacity-25"
                        >
                          {taskDay === "today" ? (
                            <ChevronRight className="h-4 w-4" />
                          ) : (
                            <ChevronLeft className="h-4 w-4" />
                          )}
                        </Button>
                      </div>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="flex-1 min-h-0 flex flex-col pt-1">
                    <div className="space-y-2 mb-4 flex-shrink-0">
                      <div className="flex gap-2">
                        <Input
                          placeholder={`Add a task for ${taskDay}...`}
                          value={newTodo}
                          onChange={(e) => setNewTodo(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && addTodo()}
                          className="bg-gray-800 border-gray-700 text-white"
                        />
                        <Button
                          onClick={addTodo}
                          size="sm"
                          disabled={!newTodo.trim() || userCompanions.length === 0}
                          className="bg-purple-600 hover:bg-purple-700"
                        >
                          <Plus className="w-4 h-4" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2">
                        <Select value={newTodoCategory} onValueChange={(v) => setNewTodoCategory(v as TaskCategory)}>
                          <SelectTrigger className="bg-gray-800 border-gray-700 text-white text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {TASK_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <Select value={newTodoDifficulty} onValueChange={(v) => setNewTodoDifficulty(v as Difficulty)}>
                          <SelectTrigger className="bg-gray-800 border-gray-700 text-white text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Easy">Easy · 10 XP</SelectItem>
                            <SelectItem value="Medium">Medium · 20 XP</SelectItem>
                            <SelectItem value="Hard">Hard · 30 XP</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select value={newTodoRecurrence} onValueChange={(v) => setNewTodoRecurrence(v as any)}>
                          <SelectTrigger className="bg-gray-800 border-gray-700 text-white text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">One-time</SelectItem>
                            <SelectItem value="daily">Daily</SelectItem>
                            <SelectItem value="weekly">Weekly</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select
                          value={newTodoVisibility}
                          onValueChange={(value) => setNewTodoVisibility(value as "public" | "private")}
                        >
                          <SelectTrigger
                            className="bg-gray-800 border-gray-700 text-white text-xs"
                            aria-label="Task privacy"
                            title="Public tasks can appear in community progress. Posting a completion still requires your action."
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="private">
                              <span className="flex items-center gap-2"><Lock className="h-3.5 w-3.5" /> Private</span>
                            </SelectItem>
                            <SelectItem value="public">
                              <span className="flex items-center gap-2"><Globe2 className="h-3.5 w-3.5" /> Public</span>
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        <Select
                          value={newTodoAssignedCharacterId === "" ? "" : String(newTodoAssignedCharacterId)}
                          onValueChange={(v) => {
                            if (v === "__random__") {
                              if (userCompanions.length > 0) {
                                setNewTodoAssignedCharacterId(
                                  userCompanions[Math.floor(Math.random() * userCompanions.length)].id,
                                )
                              }
                              return
                            }
                            setNewTodoAssignedCharacterId(v === "" ? "" : Number(v))
                          }}
                        >
                          <SelectTrigger className="bg-gray-800 border-gray-700 text-white text-xs">
                            <SelectValue placeholder="Companion" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__random__">
                              <div className="flex items-center gap-2">
                                <Shuffle className="w-3.5 h-3.5 text-purple-400" />
                                <span>Random</span>
                              </div>
                            </SelectItem>
                            {userCompanions.map((c) => (
                              <SelectItem key={c.id} value={String(c.id)}>
                                <div className="flex items-center gap-2">
                                  <img src={c.avatar} alt="" className="w-4 h-4 rounded-full object-cover" />
                                  <span>{c.name}</span>
                                </div>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <p className="text-[11px] text-gray-500">
                        Public tasks can appear in community progress. Completion posts are shared only when you choose Post to Social.
                      </p>
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto -mr-2 pr-2">
                    {visibleTodos.length === 0 ? (
                      <div className="text-center py-8 text-sm text-gray-500">
                        No tasks for {taskDay} yet — add one to get started.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {visibleTodos.map((todo) => (
                          <div
                            key={todo.id}
                            className={`relative flex items-center gap-3 p-3 rounded-lg bg-gray-800/50 hover:bg-gray-800 transition-colors ${floatingXp?.id === todo.id ? "animate-task-pop" : ""}`}
                          >
                            {floatingXp?.id === todo.id && (
                              <span className="animate-float-xp pointer-events-none absolute right-10 top-1 text-sm font-bold text-purple-300">
                                +{floatingXp.xp} XP <span className="text-yellow-300">+{floatingXp.coins} 🪙</span>
                              </span>
                            )}
                            <Checkbox
                              id={`cb-${todo.id}`}
                              checked={todo.completed}
                              onCheckedChange={() =>
                                toggleTodo(
                                  todo.id,
                                  typeof document !== "undefined" ? document.getElementById(`cb-${todo.id}`) : null,
                                )
                              }
                            />
                            <div className="flex-1 min-w-0">
                              {editingTodo === todo.id ? (
                                <Input
                                  value={todo.text}
                                  onChange={(e) => updateTodo(todo.id, { text: e.target.value })}
                                  onBlur={() => setEditingTodo(null)}
                                  onKeyDown={(e) => e.key === "Enter" && setEditingTodo(null)}
                                  className="bg-gray-700 border-gray-600 text-white text-sm"
                                  autoFocus
                                />
                              ) : (
                                <>
                                  <p className={`text-sm ${todo.completed ? "line-through text-gray-500" : "text-white"}`}>
                                    {todo.text}
                                  </p>
                                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                    <Badge variant="outline" className="text-[10px] text-gray-400 border-gray-700 px-1.5 py-0">{todo.category}</Badge>
                                    <Badge variant="outline" className="text-[10px] text-gray-400 border-gray-700 px-1.5 py-0">{todo.difficulty}</Badge>
                                    {todo.recurrence && todo.recurrence !== "none" && (
                                      <Badge variant="outline" className="text-[10px] text-blue-300 border-blue-700/50 px-1.5 py-0">{todo.recurrence}</Badge>
                                    )}
                                    {todo.assignedCharacterId && (
                                      <Badge variant="outline" className="text-[10px] text-white border-purple-700/50 px-1.5 py-0">
                                        {userCompanions.find((c) => c.id === todo.assignedCharacterId)?.name || "?"}
                                      </Badge>
                                    )}
                                    <Badge
                                      variant="outline"
                                      className={`text-[10px] px-1.5 py-0 ${
                                        todo.visibility === "public"
                                          ? "border-green-700/60 text-green-300"
                                          : "border-gray-700 text-gray-400"
                                      }`}
                                    >
                                      {todo.visibility === "public" ? "Public" : "Private"}
                                    </Badge>
                                    <span className="text-[10px] text-purple-400">+{Math.floor(todo.xp * xpMultiplier)} XP</span>
                                  </div>
                                  <div className="mt-2 flex items-center gap-2 flex-wrap">
                                    <Select
                                      value={todo.visibility ?? "private"}
                                      onValueChange={(visibility) =>
                                        updateTodo(todo.id, { visibility: visibility as "public" | "private" })
                                      }
                                    >
                                      <SelectTrigger
                                        className="h-8 w-[132px] bg-gray-800 border-gray-700 text-xs text-white"
                                        aria-label={`Visibility for ${todo.text}`}
                                        title="Public tasks appear in community progress. This does not create a completion post."
                                      >
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="private">
                                          <span className="flex items-center gap-2"><Lock className="h-3.5 w-3.5" /> Private</span>
                                        </SelectItem>
                                        <SelectItem value="public">
                                          <span className="flex items-center gap-2"><Globe2 className="h-3.5 w-3.5" /> Public</span>
                                        </SelectItem>
                                      </SelectContent>
                                    </Select>
                                    <span className="text-[10px] text-gray-500">
                                      {todo.visibility === "public"
                                        ? "Visible in community progress"
                                        : "Only visible to you"}
                                    </span>
                                  </div>
                                  {todo.completed && (
                                    <div className="mt-2">
                                      {todo.socialPostId ? (
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => setCurrentView("social")}
                                          className="h-7 px-2 text-xs text-green-300 hover:text-green-200"
                                          aria-label={`Posted ${todo.text}. View in feed`}
                                        >
                                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" /> Posted · View in feed
                                        </Button>
                                      ) : (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          onClick={() => void postCompletedTodo(todo)}
                                          disabled={postingTaskIds.has(todo.id)}
                                          className="h-7 px-2 text-xs border-purple-500/40 bg-transparent text-purple-200 hover:bg-purple-500/10"
                                          aria-label={
                                            postingTaskIds.has(todo.id)
                                              ? `Posting ${todo.text} to social`
                                              : `Post completed task ${todo.text} to social. This makes the task public.`
                                          }
                                          title="Makes this task public and shares its completion"
                                        >
                                          <Globe2 className="mr-1.5 h-3.5 w-3.5" />
                                          {postingTaskIds.has(todo.id) ? "Posting…" : "Post to Social"}
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                            <div className="flex gap-1">
                              <Button variant="ghost" size="sm" onClick={() => setEditingTodo(todo.id)} className="p-1 h-7 w-7">
                                <Edit className="w-3.5 h-3.5" />
                              </Button>
                              <Button variant="ghost" size="sm" onClick={() => deleteTodo(todo.id)} className="p-1 h-7 w-7 text-red-400">
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          </div>
        ) : currentView === "social" ? (
          <SocialFeed
            currentUserId={userId}
            currentUsername={userInfo.username}
            refreshKey={socialRefreshKey}
            onGoToTasks={backToDashboard}
          />
        ) : currentView === "characters" ? (
          <CharacterSelection
            allCharacters={availableCharacters}
            currentCompanions={userCompanions}
            onSelectCompanions={selectCompanions}
            onBack={backToDashboard}
            sidebarOpen={sidebarOpen}
            setSidebarOpen={setSidebarOpen}
            userPlan={userInfo.plan}
            lockedIds={availableCharacters
              .filter((c) => !unlockedCharacterIds.includes(c.id))
              .map((c) => c.id)}
            onOpenGacha={() => setCurrentView("gacha")}
          />
        ) : currentView === "gacha" ? (
          <GachaMachine
            coins={coins}
            pool={availableCharacters}
            unlockedIds={unlockedCharacterIds}
            crewIds={userCompanions.map((c) => c.id)}
            maxCompanions={maxCompanions}
            rollsSinceNew={rollsSinceNew}
            plan={userInfo.plan}
            onRoll={doGachaRoll}
            onAddToCrew={addToCrewFromGacha}
            onUpgrade={handleUpgrade}
          />
        ) : currentView === "premium" ? (
          <div className="p-6 max-w-4xl mx-auto pt-14 lg:pt-6">
            <h1 className="text-2xl font-bold mb-1">Premium features</h1>
            <p className="text-gray-400 mb-6">Unlock the full potential of TaskTomo</p>
            <PremiumFeatures userPlan={userInfo.plan} onUpgrade={handleUpgrade} />
          </div>
        ) : currentView === "profile" ? (
          <UserProfilePanel
            userInfo={userInfo}
            onBack={backToDashboard}
            onUpdateUsername={updateUsername}
            onCancelPremium={handleCancelPremium}
            onDeleteAccount={handleDeleteAccount}
            onSendFeedback={async (text) => {
              const ok = await submitFeedback(userId, userInfo.email, text)
              setSystemMessages((p) => [
                ...p,
                ok
                  ? "System: Thanks for the feedback! 💜"
                  : "System: Couldn't send feedback — please try again.",
              ])
            }}
            soundEnabled={soundEnabled}
            onToggleSound={(enabled) => setSoundEnabled(enabled)}
            persona={persona}
            onUpdatePersona={(p) => setPersona(p)}
            sidebarOpen={sidebarOpen}
            setSidebarOpen={setSidebarOpen}
          />
        ) : activeCharacter ? (
          <ChatInterface
            character={activeCharacter}
            onBack={backToDashboard}
            chatHistory={chatHistories[activeCharacter.id] || []}
            onUpdateChatHistory={(messages) => updateChatHistory(activeCharacter.id, messages as ChatMessage[])}
            onUpdateBondLevel={(increment) => updateBondLevel(activeCharacter.id, increment)}
            sidebarOpen={sidebarOpen}
            setSidebarOpen={setSidebarOpen}
            userTasks={todayTodos as any}
            userPlan={userInfo.plan}
            userInfo={userInfo}
            personaHint={personaHint}
          />
        ) : null}
      </div>

      <CelebrationOverlay
        celebration={celebrationQueue[0] ?? null}
        onDismiss={() => setCelebrationQueue((prev) => prev.slice(1))}
        playSound={playSound}
      />
      <FocusTimer
        open={focusOpen}
        onOpenChange={setFocusOpen}
        companions={userCompanions}
        todos={todayTodos}
        onSessionComplete={handleFocusComplete}
        playSound={playSound}
      />
    </div>
  )
}

function Stat({
  icon, label, value, hint, accent,
}: {
  icon: React.ReactNode
  label: string
  value: string
  hint?: string
  accent: "purple" | "orange" | "green" | "blue"
}) {
  const accentText = {
    purple: "text-purple-400",
    orange: "text-orange-400",
    green: "text-green-400",
    blue: "text-blue-400",
  }[accent]
  return (
    <Card className="bg-gray-900 border-gray-800 text-white">
      <CardContent className="p-4">
        <div className="flex items-center justify-between mb-1">
          <p className="text-[11px] text-gray-500">{label}</p>
          {icon}
        </div>
        <p className={`text-xl sm:text-2xl font-bold ${accentText}`}>{value}</p>
        {hint && <p className="text-[10px] text-gray-500 mt-0.5 truncate">{hint}</p>}
      </CardContent>
    </Card>
  )
}
