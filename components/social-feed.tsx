"use client"

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  addSocialReply,
  ensureDailyCompanionPosts,
  fetchPublicProgress,
  fetchSocialFeed,
  toggleSocialReaction,
  type PublicTaskProgress,
  type SocialPost,
  type SocialReactionName,
} from "@/lib/social"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Globe2,
  HeartHandshake,
  Lock,
  MessageCircle,
  RefreshCw,
  Send,
  Sparkles,
  Target,
  Users,
} from "lucide-react"

type FeedFilter = "community" | "mine"
type FeedLoadResult = "loaded" | "failed" | "superseded"
type LooseRecord = Record<string, unknown>

interface ReactionOverride {
  delta: number
  selected: boolean
  saved: boolean
}

interface SocialFeedProps {
  currentUserId: string
  currentUsername: string
  refreshKey?: number
  onGoToTasks: () => void
}

interface ViewReply {
  id: string
  body: string
  username: string
  avatar?: string
  createdAt?: string
  isAi: boolean
}

interface ViewPost {
  id: string
  body: string
  username: string
  userId?: string
  avatar?: string
  createdAt?: string
  isAi: boolean
  audience: "public" | "private"
  taskTitle?: string
  category?: string
  xp: number
  streak: number
  completed: boolean
  aiStatus?: string
  replies: ViewReply[]
  reactions: Record<string, number>
  reacted: Set<string>
}

const REACTIONS: Array<{ name: SocialReactionName; label: string; symbol: string }> = [
  { name: "cheer" as SocialReactionName, label: "Cheer", symbol: "🙌" },
  { name: "respect" as SocialReactionName, label: "Respect", symbol: "🫡" },
  { name: "relatable" as SocialReactionName, label: "Relatable", symbol: "🤝" },
]

const MAX_FEED_POSTS = 30
const MAX_PROGRESS_ITEMS = 6
const MAX_VISIBLE_REPLIES = 5

function record(value: unknown): LooseRecord {
  return value && typeof value === "object" ? (value as LooseRecord) : {}
}

function text(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim()
}

function number(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function boolean(...values: unknown[]): boolean {
  return values.find((value) => typeof value === "boolean") === true
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase()
}

function formatTime(value?: string): string {
  if (!value) return "Recently"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Recently"
  const elapsed = Date.now() - date.getTime()
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 1) return "Just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function normalizeReply(value: unknown, index: number): ViewReply {
  const reply = record(value)
  const author = record(reply.author ?? reply.profile ?? reply.companion)
  const companion = record(reply.companion)
  const username = text(reply.username, reply.author_name, author.username, author.name, companion.name) ?? "TaskTomo member"
  const authorType = text(reply.authorType, reply.actorType, reply.author_type, reply.actor_type, author.type)?.toLowerCase()
  return {
    id: text(reply.id) ?? `reply-${index}`,
    body: text(reply.body, reply.content, reply.message) ?? "",
    username,
    avatar: text(reply.avatarUrl, reply.avatar_url, reply.author_avatar, author.avatar_url, author.avatar, companion.avatarUrl),
    createdAt: text(reply.createdAt, reply.created_at),
    isAi: boolean(reply.is_ai, reply.is_companion, author.is_ai) || authorType === "ai" || authorType === "companion",
  }
}

function normalizePost(post: SocialPost, currentUserId?: string): ViewPost {
  const source = record(post)
  const author = record(source.author ?? source.profile ?? source.companion)
  const companion = record(source.companion)
  const task = record(source.task ?? source.taskSnapshot ?? source.task_metadata)
  const reactionSource = record(source.reaction_counts ?? source.reactions)
  const rawReacted = source.viewer_reactions ?? source.user_reactions ?? source.reacted_by_me
  const reacted = new Set<string>()
  if (Array.isArray(rawReacted)) {
    rawReacted.forEach((item) => {
      const name = typeof item === "string" ? item : text(record(item).name, record(item).reaction)
      if (name) reacted.add(name.toLowerCase())
    })
  } else if (rawReacted && typeof rawReacted === "object") {
    Object.entries(record(rawReacted)).forEach(([name, selected]) => selected && reacted.add(name.toLowerCase()))
  }

  if (Array.isArray(source.reactions)) {
    source.reactions.forEach((item) => {
      const reaction = record(item)
      const name = text(reaction.reactionType, reaction.reaction_type)
      const actorUserId = text(reaction.actorUserId, reaction.actor_user_id)
      if (name && currentUserId && actorUserId === currentUserId) reacted.add(name.toLowerCase())
    })
  }

  const authorType = text(source.authorType, source.author_type, source.actor_type, source.post_type, author.type)?.toLowerCase()
  const replies = Array.isArray(source.replies) ? source.replies.map(normalizeReply) : []
  const status = text(source.status, task.status)?.toLowerCase()
  const audience = text(source.audience, source.visibility, task.visibility)?.toLowerCase()

  return {
    id: text(source.id) ?? "",
    body: text(source.body, source.content, source.message) ?? "",
    username: text(source.username, source.author_name, author.username, author.name, companion.name) ?? "TaskTomo member",
    userId: text(source.authorUserId, source.user_id, source.author_id, author.id),
    avatar: text(source.avatarUrl, source.avatar_url, source.author_avatar, author.avatar_url, author.avatar, companion.avatarUrl),
    createdAt: text(source.createdAt, source.created_at),
    isAi:
      boolean(source.is_ai, source.is_companion, author.is_ai) ||
      authorType === "ai" ||
      authorType === "companion" ||
      authorType === "companion_broadcast",
    audience: audience === "private" ? "private" : "public",
    taskTitle: text(source.taskTitle, source.task_title, source.title, task.title, task.text, task.name),
    category: text(source.task_category, source.category, task.category),
    xp: number(source.xp),
    streak: number(source.streak),
    completed:
      boolean(source.completed, source.is_completed, task.completed) ||
      text(source.kind)?.toLowerCase() === "completion" ||
      status === "completed" ||
      status === "complete",
    aiStatus: text(source.ai_engagement_status, source.aiEngagementStatus),
    replies,
    reactions: {
      cheer: Array.isArray(source.reactions)
        ? source.reactions.filter((item) => text(record(item).reactionType, record(item).reaction_type) === "cheer").length
        : number(reactionSource.cheer ?? source.cheer_count),
      respect: Array.isArray(source.reactions)
        ? source.reactions.filter((item) => text(record(item).reactionType, record(item).reaction_type) === "respect").length
        : number(reactionSource.respect ?? source.respect_count),
      relatable: Array.isArray(source.reactions)
        ? source.reactions.filter((item) => text(record(item).reactionType, record(item).reaction_type) === "relatable").length
        : number(reactionSource.relatable ?? source.relatable_count),
    },
    reacted,
  }
}

function FeedSkeleton() {
  return (
    <div className="space-y-4" aria-label="Loading social feed">
      {[0, 1, 2].map((item) => (
        <Card key={item} className="border-gray-700 bg-gray-900 text-white">
          <CardContent className="space-y-4 p-4 sm:p-5">
            <div className="flex items-center gap-3">
              <Skeleton className="h-10 w-10 rounded-full bg-gray-700" />
              <div className="space-y-2">
                <Skeleton className="h-4 w-32 bg-gray-700" />
                <Skeleton className="h-3 w-20 bg-gray-800" />
              </div>
            </div>
            <Skeleton className="h-4 w-full bg-gray-700" />
            <Skeleton className="h-4 w-3/4 bg-gray-700" />
            <div className="flex gap-2">
              <Skeleton className="h-10 w-24 bg-gray-800" />
              <Skeleton className="h-10 w-24 bg-gray-800" />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function CommunityProgress({ items }: { items: PublicTaskProgress[] }) {
  const visible = items.slice(0, MAX_PROGRESS_ITEMS)
  const completeCount = items.filter((item) => {
    const value = record(item)
    return boolean(value.completed, value.is_completed) || text(value.status)?.toLowerCase() === "completed"
  }).length

  return (
    <Card className="border-purple-500/30 bg-gradient-to-br from-purple-950/35 to-gray-900 text-white">
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 p-4 pb-2 sm:p-5 sm:pb-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Users className="h-4 w-4 text-purple-300" aria-hidden="true" /> Community progress
          </h2>
          <p className="mt-1 text-xs text-gray-400">A quick pulse of what the crew is working on.</p>
        </div>
        <Badge className="shrink-0 border-green-500/30 bg-green-950/50 text-green-300 hover:bg-green-950/50">
          {completeCount}/{items.length} done
        </Badge>
      </CardHeader>
      <CardContent className="p-4 pt-2 sm:p-5 sm:pt-2">
        {visible.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-700 px-3 py-4 text-center text-sm text-gray-400">
            Public task progress will appear here.
          </p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2" aria-label="Recent public task progress">
            {visible.map((item, index) => {
              const value = record(item)
              const task = record(value.task)
              const done =
                boolean(value.completed, value.is_completed, task.completed) ||
                ["completed", "complete"].includes(text(value.status, task.status)?.toLowerCase() ?? "")
              const username = text(value.username, value.author_name, record(value.author).username) ?? "A community member"
              const title = text(value.taskName, value.task_title, value.title, value.body, task.title, task.text) ?? "Public task"
              const category = text(value.category, value.task_category, task.category)
              return (
                <li
                  key={text(value.id, value.taskId) ?? `${text(value.ownerId) ?? username}-${index}`}
                  className="flex min-w-0 gap-2 rounded-lg bg-gray-950/45 p-2.5"
                >
                  {done ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-400" aria-hidden="true" />
                  ) : (
                    <Circle className="mt-0.5 h-4 w-4 shrink-0 text-purple-300" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <p className={`truncate text-sm ${done ? "text-gray-400 line-through" : "text-gray-100"}`}>{title}</p>
                    <p className="mt-0.5 truncate text-xs text-gray-500">
                      {username}{category ? ` · ${category}` : ""} · {done ? "Completed" : "In progress"}
                    </p>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        {items.length > MAX_PROGRESS_ITEMS && (
          <p className="mt-2 text-right text-xs text-gray-500">Showing {MAX_PROGRESS_ITEMS} of {items.length} public tasks</p>
        )}
      </CardContent>
    </Card>
  )
}

function PostCard({
  post,
  currentUsername,
  pendingReactions,
  onReact,
  onReply,
}: {
  post: ViewPost
  currentUsername: string
  pendingReactions: Set<string>
  onReact: (post: ViewPost, reaction: SocialReactionName) => void
  onReply: (postId: string, body: string) => Promise<boolean>
}) {
  const [repliesOpen, setRepliesOpen] = useState(false)
  const [composerOpen, setComposerOpen] = useState(false)
  const [reply, setReply] = useState("")
  const [replying, setReplying] = useState(false)
  const [replyError, setReplyError] = useState<string | null>(null)
  const visibleReplies = repliesOpen ? post.replies.slice(-MAX_VISIBLE_REPLIES) : post.replies.slice(-2)
  const aiQueued = post.aiStatus?.toLowerCase() === "pending" || post.aiStatus?.toLowerCase() === "queued"

  const submitReply = async (event: FormEvent) => {
    event.preventDefault()
    const body = reply.trim()
    if (!body || replying) return
    setReplying(true)
    setReplyError(null)
    const succeeded = await onReply(post.id, body)
    if (succeeded) {
      setReply("")
      setComposerOpen(false)
      setRepliesOpen(true)
    } else {
      setReplyError("Your reply was not posted. Try again when you’re ready.")
    }
    setReplying(false)
  }

  return (
    <article aria-labelledby={`post-author-${post.id}`}>
      <Card className={`overflow-hidden bg-gray-900 text-white ${post.isAi ? "border-violet-500/40" : "border-gray-700"}`}>
        <CardContent className="p-4 sm:p-5">
          <header className="flex min-w-0 items-start gap-3">
            <Avatar className={`h-10 w-10 border ${post.isAi ? "border-violet-400/50" : "border-gray-700"}`}>
              <AvatarImage src={post.avatar} alt="" />
              <AvatarFallback className={post.isAi ? "bg-violet-950 text-violet-200" : "bg-gray-800 text-gray-200"}>
                {post.isAi ? <Bot className="h-5 w-5" aria-hidden="true" /> : initials(post.username)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h2 id={`post-author-${post.id}`} className="truncate text-sm font-semibold text-white">{post.username}</h2>
                {post.isAi && (
                  <Badge className="border-violet-500/40 bg-violet-950/70 text-[10px] text-violet-200 hover:bg-violet-950/70">
                    <Sparkles className="mr-1 h-3 w-3" aria-hidden="true" /> AI companion
                  </Badge>
                )}
                <span className="text-xs text-gray-500">{formatTime(post.createdAt)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-400">
                <span className="inline-flex items-center gap-1">
                  {post.audience === "public" ? <Globe2 className="h-3 w-3" aria-hidden="true" /> : <Lock className="h-3 w-3" aria-hidden="true" />}
                  {post.audience === "public" ? "Public" : "Private"}
                </span>
                {post.completed && <span className="font-medium text-green-400">Task completed</span>}
              </div>
            </div>
          </header>

          {(post.taskTitle || post.category || (!post.isAi && post.completed && (post.xp > 0 || post.streak > 0))) && (
            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-gray-800 bg-gray-950/50 px-3 py-2">
              <Target className="h-4 w-4 text-purple-300" aria-hidden="true" />
              {post.taskTitle && <span className="min-w-0 text-sm font-medium text-gray-200">{post.taskTitle}</span>}
              {post.category && <Badge variant="outline" className="border-gray-700 text-[10px] text-gray-400">{post.category}</Badge>}
              {!post.isAi && post.completed && post.xp > 0 && (
                <Badge variant="outline" className="border-purple-500/40 text-[10px] text-purple-300">+{post.xp} XP</Badge>
              )}
              {!post.isAi && post.completed && post.streak > 0 && (
                <Badge variant="outline" className="border-orange-500/40 text-[10px] text-orange-300">{post.streak}d streak</Badge>
              )}
            </div>
          )}

          {post.body && <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-gray-200">{post.body}</p>}

          {aiQueued && !post.isAi && (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-violet-500/20 bg-violet-950/25 px-3 py-2 text-xs text-violet-200">
              <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Finding your hype crew… AI companion engagement is queued.</span>
            </div>
          )}
          {post.aiStatus?.toLowerCase() === "complete" && !post.isAi && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-gray-500">
              <CheckCircle2 className="h-3.5 w-3.5 text-violet-300" aria-hidden="true" /> AI companion engagement complete
            </p>
          )}

          <div className="mt-4 flex flex-wrap gap-2 border-t border-gray-800 pt-3" aria-label="Post reactions">
            {REACTIONS.map((reaction) => {
              const pendingKey = `${post.id}:${reaction.name}`
              const selected = post.reacted.has(String(reaction.name).toLowerCase())
              return (
                <Button
                  key={reaction.name}
                  type="button"
                  variant="ghost"
                  aria-pressed={selected}
                  aria-label={`${reaction.label} reaction, ${post.reactions[String(reaction.name)] ?? 0} reactions`}
                  disabled={pendingReactions.has(pendingKey)}
                  onClick={() => onReact(post, reaction.name)}
                  className={`min-h-10 rounded-full px-3 text-xs ${
                    selected
                      ? "bg-purple-900/60 text-purple-100 hover:bg-purple-900/80 hover:text-white"
                      : "bg-gray-800/70 text-gray-300 hover:bg-gray-800 hover:text-white"
                  }`}
                >
                  <span aria-hidden="true">{reaction.symbol}</span>
                  {reaction.label}
                  <span className="text-gray-400">{post.reactions[String(reaction.name)] ?? 0}</span>
                </Button>
              )
            })}
            <Button
              type="button"
              variant="ghost"
              onClick={() => setComposerOpen((open) => !open)}
              aria-expanded={composerOpen}
              className="min-h-10 rounded-full bg-gray-800/70 px-3 text-xs text-gray-300 hover:bg-gray-800 hover:text-white"
            >
              <MessageCircle className="h-4 w-4" aria-hidden="true" /> Reply {post.replies.length > 0 && post.replies.length}
            </Button>
          </div>

          {post.replies.length > 0 && (
            <section className="mt-4 border-l-2 border-gray-800 pl-3 sm:pl-4" aria-label={`Replies to ${post.username}`}>
              <div className="space-y-3">
                {visibleReplies.map((item) => (
                  <div key={item.id} className="flex gap-2.5">
                    <Avatar className="h-7 w-7 border border-gray-700">
                      <AvatarImage src={item.avatar} alt="" />
                      <AvatarFallback className={item.isAi ? "bg-violet-950 text-[10px] text-violet-200" : "bg-gray-800 text-[10px] text-gray-300"}>
                        {item.isAi ? <Bot className="h-3.5 w-3.5" aria-hidden="true" /> : initials(item.username)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1 rounded-lg bg-gray-800/55 px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-gray-200">{item.username}</span>
                        {item.isAi && <Badge className="h-4 border-violet-500/30 bg-violet-950/60 px-1.5 text-[9px] text-violet-200 hover:bg-violet-950/60">AI companion</Badge>}
                        <span className="text-[10px] text-gray-500">{formatTime(item.createdAt)}</span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-gray-300">{item.body}</p>
                    </div>
                  </div>
                ))}
              </div>
              {post.replies.length > 2 && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setRepliesOpen((open) => !open)}
                  aria-expanded={repliesOpen}
                  className="mt-2 min-h-10 px-2 text-xs text-purple-300 hover:bg-purple-950/30 hover:text-purple-200"
                >
                  {repliesOpen ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                  {repliesOpen ? "Show fewer replies" : `Show up to ${Math.min(post.replies.length, MAX_VISIBLE_REPLIES)} replies`}
                </Button>
              )}
            </section>
          )}

          {composerOpen && (
            <form onSubmit={submitReply} className="mt-4 space-y-2">
              <label htmlFor={`reply-${post.id}`} className="text-xs font-medium text-gray-300">Reply as {currentUsername}</label>
              <Textarea
                id={`reply-${post.id}`}
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                placeholder="Add specific encouragement…"
                maxLength={500}
                rows={3}
                disabled={replying}
                className="min-h-20 resize-y border-gray-700 bg-gray-950 text-sm text-white placeholder:text-gray-500 focus-visible:ring-purple-500"
              />
              {replyError && <p role="alert" className="text-xs text-red-300">{replyError}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-gray-500">{reply.length}/500</span>
                <Button type="submit" disabled={!reply.trim() || replying} className="min-h-10 bg-purple-600 hover:bg-purple-700">
                  {replying ? <RefreshCw className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Send aria-hidden="true" />}
                  {replying ? "Posting…" : "Post reply"}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </article>
  )
}

export default function SocialFeed({ currentUserId, currentUsername, refreshKey, onGoToTasks }: SocialFeedProps) {
  const [filter, setFilter] = useState<FeedFilter>("community")
  const [posts, setPosts] = useState<SocialPost[]>([])
  const [progress, setProgress] = useState<PublicTaskProgress[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState("")
  const [pendingReactions, setPendingReactions] = useState<Set<string>>(new Set())
  const [reactionOverrides, setReactionOverrides] = useState<Record<string, ReactionOverride>>({})
  const requestId = useRef(0)

  const loadFeed = useCallback(async (showSkeleton = false, settledReactionKey?: string): Promise<FeedLoadResult> => {
    const activeRequest = ++requestId.current
    if (showSkeleton) setLoading(true)
    else setRefreshing(true)
    setError(null)
    setStatus("Refreshing the social feed")
    try {
      await ensureDailyCompanionPosts()
      const [nextPosts, nextProgress] = await Promise.all([fetchSocialFeed(filter), fetchPublicProgress()])
      if (activeRequest !== requestId.current) return "superseded"
      setReactionOverrides((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([key, override]) => key !== settledReactionKey && !override.saved),
        ),
      )
      setPosts(nextPosts.slice(0, MAX_FEED_POSTS))
      setProgress(nextProgress)
      setStatus(`Feed updated with ${Math.min(nextPosts.length, MAX_FEED_POSTS)} posts`)
      return "loaded"
    } catch (loadError) {
      if (activeRequest !== requestId.current) return "superseded"
      console.error("Unable to load social feed", loadError)
      setError("We couldn’t load the feed. Your existing content is still safe.")
      setStatus("The social feed could not be updated")
      return "failed"
    } finally {
      if (activeRequest === requestId.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [filter])

  useEffect(() => {
    void loadFeed(true)
  }, [loadFeed, refreshKey])

  const viewPosts = useMemo(
    () =>
      posts
        .map((post) => normalizePost(post, currentUserId))
        .filter((post) => post.id)
        .map((post) => {
          const reactions = { ...post.reactions }
          const reacted = new Set(post.reacted)
          REACTIONS.forEach(({ name }) => {
            const reactionName = String(name).toLowerCase()
            const override = reactionOverrides[`${post.id}:${reactionName}`]
            if (!override) return
            reactions[reactionName] = Math.max(0, (reactions[reactionName] ?? 0) + override.delta)
            if (override.selected) reacted.add(reactionName)
            else reacted.delete(reactionName)
          })
          return { ...post, reactions, reacted }
        }),
    [currentUserId, posts, reactionOverrides],
  )

  const react = async (post: ViewPost, reaction: SocialReactionName) => {
    const key = `${post.id}:${reaction}`
    if (pendingReactions.has(key)) return
    const reactionName = String(reaction).toLowerCase()
    const wasSelected = post.reacted.has(reactionName)
    setPendingReactions((current) => new Set(current).add(key))
    setReactionOverrides((current) => ({
      ...current,
      [key]: { delta: wasSelected ? -1 : 1, selected: !wasSelected, saved: false },
    }))
    try {
      await toggleSocialReaction(post.id, reaction)
      setReactionOverrides((current) =>
        current[key] ? { ...current, [key]: { ...current[key], saved: true } } : current,
      )
      setStatus(`${reaction} reaction updated`)
      const refreshResult = await loadFeed(false, key)
      if (refreshResult === "failed") {
        setError("Reaction saved, but the feed could not refresh. The updated reaction is shown locally.")
        setStatus("Reaction saved; refresh failed")
      }
    } catch (reactionError) {
      console.error("Unable to update reaction", reactionError)
      setError("That reaction didn’t save. Try it again.")
      setStatus("Reaction update failed")
      setReactionOverrides((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
    } finally {
      setPendingReactions((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }

  const reply = async (postId: string, body: string): Promise<boolean> => {
    try {
      const result = await addSocialReply(postId, body, currentUsername)
      setPosts((current) =>
        current.map((post) =>
          post.id === postId && !post.replies.some((item) => item.id === result.id)
            ? { ...post, replies: [...post.replies, result] }
            : post,
        ),
      )
      setStatus("Reply posted")
      void loadFeed(false).then((refreshResult) => {
        if (refreshResult === "failed") {
          setError("Reply saved, but the feed could not refresh. Your reply is shown locally.")
          setStatus("Reply saved; refresh failed")
        }
      })
      return true
    } catch (replyError) {
      console.error("Unable to add reply", replyError)
      setStatus("Reply failed to post")
      return false
    }
  }

  const changeFilter = (nextFilter: FeedFilter) => {
    if (nextFilter === filter) return
    requestId.current += 1
    setPosts([])
    setProgress([])
    setReactionOverrides({})
    setError(null)
    setFilter(nextFilter)
  }

  return (
    <main className="h-full overflow-y-auto bg-gray-950 px-3 py-5 text-white sm:px-5 sm:py-7">
      <div className="mx-auto w-full max-w-[720px] space-y-5">
        <header className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-purple-300">
                <HeartHandshake className="h-4 w-4" aria-hidden="true" /> Productivity network
              </p>
              <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">Progress feels better together.</h1>
              <p className="mt-2 max-w-xl text-sm leading-6 text-gray-400">
                Share wins, cheer on real work, and get a boost from clearly labeled AI companions.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadFeed(false)}
              disabled={loading || refreshing}
              className="min-h-10 border-gray-700 bg-gray-900 text-gray-200 hover:bg-gray-800 hover:text-white"
            >
              <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />
              {refreshing ? "Refreshing" : "Refresh"}
            </Button>
          </div>

          <div role="tablist" aria-label="Feed filter" className="grid grid-cols-2 rounded-lg border border-gray-800 bg-gray-900 p-1">
            {(["community", "mine"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={filter === option}
                onClick={() => changeFilter(option)}
                className={`min-h-10 rounded-md px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-purple-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-950 ${
                  filter === option ? "bg-purple-600 text-white" : "text-gray-400 hover:bg-gray-800 hover:text-white"
                }`}
              >
                {option === "community" ? "Community" : "My posts"}
              </button>
            ))}
          </div>
        </header>

        {filter === "community" && !loading && <CommunityProgress items={progress} />}

        {error && (
          <Alert className="border-red-500/30 bg-red-950/25 text-red-100">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{error}</span>
              <Button type="button" variant="outline" onClick={() => void loadFeed(false)} className="min-h-10 border-red-400/40 bg-transparent text-red-100 hover:bg-red-950/60 hover:text-white">
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {loading ? (
          <FeedSkeleton />
        ) : viewPosts.length === 0 ? (
          <Card className="border-dashed border-gray-700 bg-gray-900 text-center text-white">
            <CardContent className="px-5 py-10">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-purple-950/60 text-purple-300">
                {filter === "community" ? <Users aria-hidden="true" /> : <Target aria-hidden="true" />}
              </div>
              <h2 className="mt-4 text-lg font-semibold">
                {filter === "community" ? "The community is warming up" : "Your first post starts with a task"}
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-gray-400">
                {filter === "community"
                  ? "Complete a public task to start the conversation and give the crew something real to celebrate."
                  : "Finish a task and choose Post to Social. Private tasks stay private unless you explicitly share them."}
              </p>
              <Button type="button" onClick={onGoToTasks} className="mt-5 min-h-10 bg-purple-600 hover:bg-purple-700">
                <Target aria-hidden="true" /> Go to tasks
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {viewPosts.map((post) => (
              <PostCard
                key={post.id}
                post={post}
                currentUsername={currentUsername}
                pendingReactions={pendingReactions}
                onReact={react}
                onReply={reply}
              />
            ))}
            {posts.length >= MAX_FEED_POSTS && (
              <p className="py-2 text-center text-xs text-gray-500">Showing the latest {MAX_FEED_POSTS} posts.</p>
            )}
          </div>
        )}

        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{status}</span>
        <span className="sr-only">Signed in as user {currentUserId}</span>
      </div>
    </main>
  )
}
