import { supabase } from "./supabase"

export type SocialFeedFilter = "community" | "mine"
export type SocialVisibility = "public" | "private"
export type SocialPostKind = "completion" | "update"
export type SocialReactionType = "cheer" | "respect" | "relatable"
/** Backwards-compatible UI name for a selectable reaction. */
export type SocialReactionName = SocialReactionType
export type SocialActorType = "human" | "ai"
export type SocialProvenance = "human" | "fallback" | "provider"

export interface SocialCompanion {
  id: number
  slug: string
  name: string
  avatarUrl: string
  personality: string
}

export interface SocialReply {
  id: string
  postId: string
  actorType: SocialActorType
  actorUserId: string | null
  companion: SocialCompanion | null
  username: string
  body: string
  provenance: SocialProvenance
  createdAt: string
}

export interface SocialReaction {
  id: string
  postId: string
  actorType: SocialActorType
  actorUserId: string | null
  companion: SocialCompanion | null
  reactionType: SocialReactionType
  provenance: SocialProvenance
  createdAt: string
}

export interface SocialPost {
  id: string
  authorType: SocialActorType
  authorUserId: string | null
  companion: SocialCompanion | null
  visibility: SocialVisibility
  kind: SocialPostKind
  username: string
  body: string
  taskSnapshot: Record<string, unknown> | null
  category: string | null
  xp: number
  streak: number
  aiEngagementStatus: "pending" | "complete"
  sourceKey: string | null
  createdAt: string
  updatedAt: string
  replies: SocialReply[]
  reactions: SocialReaction[]
}

export interface PublicTaskProgress {
  ownerId: string
  taskId: string
  username: string
  taskName: string
  category: string | null
  status: "pending" | "completed"
  xp: number
  dueDate: string | null
  completedAt: string | null
  updatedAt: string
}

export interface CreateSocialPostInput {
  username: string
  body: string
  /** Stable per user action (for example `task-completion:${taskId}`) for retry-safe creation. */
  idempotencyKey?: string
  visibility?: SocialVisibility
  kind?: SocialPostKind
  taskSnapshot?: Record<string, unknown> | null
  category?: string | null
  xp?: number
  streak?: number
}

export interface PublicTaskProgressInput {
  taskId: string
  taskName: string
  category?: string | null
  status: "pending" | "completed"
  xp?: number
  dueDate?: string | null
  completedAt?: string | null
}

type UnknownRow = Record<string, unknown>

const POST_SELECT = "*, author_companion:social_companions!social_posts_author_companion_id_fkey(*)"
const REPLY_SELECT = "*, actor_companion:social_companions!social_replies_actor_companion_id_fkey(*)"
const REACTION_SELECT = "*, actor_companion:social_companions!social_reactions_actor_companion_id_fkey(*)"

function oneRelation(value: unknown): UnknownRow | null {
  if (Array.isArray(value)) return (value[0] as UnknownRow | undefined) ?? null
  return value && typeof value === "object" ? (value as UnknownRow) : null
}

function rows(value: unknown): UnknownRow[] {
  return Array.isArray(value) ? value.filter((row): row is UnknownRow => Boolean(row && typeof row === "object")) : []
}

function mapCompanion(value: unknown): SocialCompanion | null {
  const row = oneRelation(value)
  if (!row) return null
  return {
    id: Number(row.id),
    slug: String(row.slug ?? ""),
    name: String(row.name ?? ""),
    avatarUrl: String(row.avatar_url ?? ""),
    personality: String(row.personality ?? ""),
  }
}

function mapReply(row: UnknownRow): SocialReply {
  return {
    id: String(row.id),
    postId: String(row.post_id),
    actorType: row.actor_type as SocialActorType,
    actorUserId: row.actor_user_id ? String(row.actor_user_id) : null,
    companion: mapCompanion(row.actor_companion),
    username: String(row.username ?? ""),
    body: String(row.body ?? ""),
    provenance: row.provenance as SocialProvenance,
    createdAt: String(row.created_at),
  }
}

function mapReaction(row: UnknownRow): SocialReaction {
  return {
    id: String(row.id),
    postId: String(row.post_id),
    actorType: row.actor_type as SocialActorType,
    actorUserId: row.actor_user_id ? String(row.actor_user_id) : null,
    companion: mapCompanion(row.actor_companion),
    reactionType: row.reaction_type as SocialReactionType,
    provenance: row.provenance as SocialProvenance,
    createdAt: String(row.created_at),
  }
}

function mapPost(row: UnknownRow): SocialPost {
  const snapshot = row.task_snapshot
  return {
    id: String(row.id),
    authorType: row.author_type as SocialActorType,
    authorUserId: row.author_user_id ? String(row.author_user_id) : null,
    companion: mapCompanion(row.author_companion),
    visibility: row.visibility as SocialVisibility,
    kind: row.kind as SocialPostKind,
    username: String(row.username ?? ""),
    body: String(row.body ?? ""),
    taskSnapshot: snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      ? (snapshot as Record<string, unknown>)
      : null,
    category: row.category ? String(row.category) : null,
    xp: Number(row.xp ?? 0),
    streak: Number(row.streak ?? 0),
    aiEngagementStatus: row.ai_engagement_status as "pending" | "complete",
    sourceKey: row.source_key ? String(row.source_key) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    replies: rows(row.social_replies).map(mapReply),
    reactions: rows(row.social_reactions).map(mapReaction),
  }
}

async function requireUser() {
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) throw error ?? new Error("Authentication required")
  return data.user
}

export async function fetchSocialFeed(filter: SocialFeedFilter = "community"): Promise<SocialPost[]> {
  await requireUser()
  const { data, error } = await supabase.rpc("fetch_social_feed", { feed_filter: filter })
  if (error) throw error
  return rows(data).map(mapPost)
}

export async function fetchPublicProgress(): Promise<PublicTaskProgress[]> {
  await requireUser()
  const { data, error } = await supabase
    .from("public_task_progress")
    .select("*")
    .order("updated_at", { ascending: false })
    .limit(24)
  if (error) throw error
  return rows(data).map((row) => ({
    ownerId: String(row.owner_id),
    taskId: String(row.task_id),
    username: String(row.username ?? ""),
    taskName: String(row.task_name ?? ""),
    category: row.category ? String(row.category) : null,
    status: row.status as "pending" | "completed",
    xp: Number(row.xp ?? 0),
    dueDate: row.due_date ? String(row.due_date) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    updatedAt: String(row.updated_at),
  }))
}

export async function createSocialPost(input: CreateSocialPostInput): Promise<SocialPost> {
  await requireUser()
  const body = input.body.trim()
  if (!body) throw new Error("Post body is required")

  const { data: created, error } = await supabase.rpc("create_social_post_with_engagements", { post_input: {
    visibility: input.visibility ?? "public",
    kind: input.kind ?? "update",
    username: input.username.trim() || "TaskTomo user",
    body,
    client_request_key: input.idempotencyKey?.trim() || null,
    task_snapshot: input.taskSnapshot ?? null,
    category: input.category ?? null,
    xp: Math.max(0, input.xp ?? 0),
    streak: Math.max(0, input.streak ?? 0),
  } })
  if (error) throw error
  if (!created || typeof created !== "object") throw new Error("Social post creation returned no post")
  const createdRow = created as UnknownRow
  const id = String(createdRow.id)

  // Creation and all fallbacks have committed at this point. Hydration is deliberately
  // best-effort so a transient read error never reports the already-created post as failed.
  const [replyResult, reactionResult] = await Promise.all([
    supabase.from("social_replies").select(REPLY_SELECT).eq("post_id", id).order("created_at"),
    supabase.from("social_reactions").select(REACTION_SELECT).eq("post_id", id).order("created_at"),
  ])
  void requestPostAiEnhancement(id)
  return mapPost({
    ...createdRow,
    social_replies: replyResult.error ? [] : replyResult.data,
    social_reactions: reactionResult.error ? [] : reactionResult.data,
  })
}

export async function addSocialReply(postId: string, body: string, username: string): Promise<SocialReply> {
  const user = await requireUser()
  const trimmedBody = body.trim()
  if (!trimmedBody) throw new Error("Reply body is required")
  const { data, error } = await supabase.from("social_replies").insert({
    post_id: postId,
    actor_type: "human",
    actor_user_id: user.id,
    username: username.trim() || "TaskTomo user",
    body: trimmedBody,
    provenance: "human",
  }).select("*, actor_companion:social_companions!social_replies_actor_companion_id_fkey(*)").single()
  if (error) throw error
  return mapReply(data as UnknownRow)
}

export async function toggleSocialReaction(postId: string, reactionType: SocialReactionType): Promise<boolean> {
  const user = await requireUser()
  const { data: existing, error: findError } = await supabase
    .from("social_reactions")
    .select("id")
    .eq("post_id", postId)
    .eq("actor_user_id", user.id)
    .eq("reaction_type", reactionType)
    .maybeSingle()
  if (findError) throw findError

  if (existing) {
    const { error } = await supabase.from("social_reactions").delete().eq("id", existing.id)
    if (error) throw error
    return false
  }

  const { error } = await supabase.from("social_reactions").insert({
    post_id: postId,
    actor_type: "human",
    actor_user_id: user.id,
    reaction_type: reactionType,
    provenance: "human",
  })
  if (error) throw error
  return true
}

export async function ensureDailyCompanionPosts(day?: string): Promise<SocialPost[]> {
  await requireUser()
  const utcDay = new Date().toISOString().slice(0, 10)
  if (day && day !== utcDay) throw new Error("Companion posts can only be ensured for the current UTC day")
  const { data, error } = await supabase.rpc("ensure_daily_companion_posts", {
    target_day: day ?? utcDay,
  })
  if (error) throw error
  const { data: posts, error: fetchError } = await supabase
    .from("social_posts")
    .select(POST_SELECT)
    .like("source_key", `companion-daily:${day ?? utcDay}:%`)
    .order("source_key")
  if (fetchError) throw fetchError
  return rows(posts ?? data).map(mapPost)
}

export async function ensurePostAiEngagements(postId: string): Promise<void> {
  await requireUser()
  const { error } = await supabase.rpc("ensure_social_post_ai_engagements", { target_post_id: postId })
  if (error) throw error

  await requestPostAiEnhancement(postId)
}

async function requestPostAiEnhancement(postId: string): Promise<void> {
  const { data: sessionData } = await supabase.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) return
  // Enhancement is best-effort because the database fallback is already complete.
  await fetch("/api/social/engage", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ postId }),
  }).then(() => undefined).catch(() => undefined)
}

export const requestPostAiEngagements = ensurePostAiEngagements

export async function replacePublicTaskProgress(
  username: string,
  tasks: PublicTaskProgressInput[],
): Promise<void> {
  await requireUser()
  const normalized = tasks.map((task) => {
    if (!task.taskId || !task.taskName.trim()) throw new Error("Every public task needs an id and name")
    return {
      task_id: task.taskId,
      task_name: task.taskName.trim(),
      category: task.category ?? null,
      status: task.status,
      xp: Math.max(0, task.xp ?? 0),
      due_date: task.dueDate ?? null,
      completed_at: task.completedAt ?? null,
    }
  })
  const { error } = await supabase.rpc("replace_public_task_progress", {
    progress_input: normalized,
    progress_username: username.trim() || "TaskTomo user",
  })
  if (error) throw error
}

/** Deletes the authenticated account only after the server has safely handled billing. */
export async function deleteAccount(): Promise<void> {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  const token = data.session?.access_token
  if (!token) throw new Error("Authentication required")
  const response = await fetch("/api/account/delete", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: unknown } | null
    throw new Error(typeof payload?.error === "string" ? payload.error : "Could not delete account")
  }
}
