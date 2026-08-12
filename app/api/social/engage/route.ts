import { createClient } from "@supabase/supabase-js"
import { type NextRequest, NextResponse } from "next/server"

const BUTTERBASE_URL = "https://api.butterbase.ai/v1/chat/completions"
const OPENAI_URL = "https://api.openai.com/v1/chat/completions"

type ClaimedReply = {
  claim_token: string
  slot: number
  reply_id: string
  fallback_body: string
  companion_name: string
  companion_personality: string
}

async function generateReplies(post: { username: string; body: string; kind: string }, jobs: ClaimedReply[]) {
  const butterbaseKey = process.env.BUTTERBASE_API_KEY
  const openaiKey = process.env.OPENAI_API_KEY
  const apiKey = butterbaseKey || openaiKey
  if (!apiKey) throw new Error("AI provider is not configured")

  let model = process.env.OPENAI_MODEL || "gpt-4.1-nano"
  if (butterbaseKey && !model.includes("/")) model = `openai/${model}`
  const bareModel = model.split("/").pop() || model
  const payload: Record<string, unknown> = {
    model,
    messages: [
      {
        role: "system",
        content: "Write two brief, warm social-network replies to a task progress post. Respect each named companion personality without romance, guilt, or pressure. Return only JSON: {\"replies\":[\"first\",\"second\"]}.",
      },
      {
        role: "user",
        content: JSON.stringify({
          post,
          companions: jobs.map((job) => ({ name: job.companion_name, personality: job.companion_personality })),
        }),
      },
    ],
    response_format: { type: "json_object" },
    stream: false,
  }
  if (/^(gpt-5|o\d)/.test(bareModel)) {
    payload.max_completion_tokens = 1380
    payload.reasoning_effort = "low"
  } else {
    payload.max_tokens = 180
    payload.temperature = 0.8
  }

  const response = await fetch(butterbaseKey ? BUTTERBASE_URL : OPENAI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25_000),
  })
  if (!response.ok) throw new Error(`AI provider returned ${response.status}`)
  const providerData = await response.json()
  const content = providerData?.choices?.[0]?.message?.content
  if (typeof content !== "string") throw new Error("AI provider returned no reply content")
  const parsed = JSON.parse(content) as { replies?: unknown }
  if (!Array.isArray(parsed.replies) || parsed.replies.length !== 2) throw new Error("AI provider returned invalid replies")
  const replies = parsed.replies.map((value) => typeof value === "string" ? value.trim() : "")
  if (replies.some((value) => !value || value.length > 500)) throw new Error("AI provider returned invalid reply length")
  return replies
}

export async function POST(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseAnon) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 })

  const authHeader = request.headers.get("authorization")
  if (!authHeader?.startsWith("Bearer ")) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  const token = authHeader.slice("Bearer ".length).trim()
  if (!token) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const body = await request.json().catch(() => null) as { postId?: unknown } | null
  if (!body || typeof body.postId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.postId)) {
    return NextResponse.json({ error: "A valid postId is required" }, { status: 400 })
  }

  const userClient = createClient(supabaseUrl, supabaseAnon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: userData, error: userError } = await userClient.auth.getUser(token)
  if (userError || !userData.user) return NextResponse.json({ error: "Invalid session" }, { status: 401 })

  const { data: post, error: postError } = await userClient.from("social_posts")
    .select("id, author_user_id, author_type, username, body, kind").eq("id", body.postId).single()
  if (postError || !post) return NextResponse.json({ error: "Post not found" }, { status: 404 })
  if (post.author_type !== "human" || post.author_user_id !== userData.user.id) {
    return NextResponse.json({ error: "Only the post owner may request engagement" }, { status: 403 })
  }

  const { data: guaranteed, error: guaranteeError } = await userClient.rpc("ensure_social_post_ai_engagements", { target_post_id: body.postId })
  if (guaranteeError) return NextResponse.json({ error: "Could not create social engagement" }, { status: 500 })

  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY
  const providerConfigured = Boolean(process.env.BUTTERBASE_API_KEY || process.env.OPENAI_API_KEY)
  if (!serviceRole || !providerConfigured) {
    return NextResponse.json({ ok: true, count: guaranteed?.length ?? 3, enhanced: false })
  }

  const { data: claimedData, error: claimError } = await userClient.rpc("claim_social_reply_enhancement", { target_post_id: body.postId })
  if (claimError) return NextResponse.json({ ok: true, count: guaranteed?.length ?? 3, enhanced: false })
  const jobs = (claimedData ?? []) as ClaimedReply[]
  if (jobs.length !== 2 || !jobs[0]?.claim_token || jobs.some((job) => job.claim_token !== jobs[0].claim_token)) {
    return NextResponse.json({ ok: true, count: guaranteed?.length ?? 3, enhanced: false })
  }

  const admin = createClient(supabaseUrl, serviceRole, { auth: { persistSession: false, autoRefreshToken: false } })
  const claimToken = jobs[0].claim_token
  let replies: string[]
  try {
    replies = await generateReplies(post, jobs)
  } catch (error) {
    console.error("Optional social reply enhancement failed", error)
    const { error: failureFinalizeError } = await admin.rpc("finish_social_reply_enhancement", {
      target_post_id: body.postId,
      target_claim_token: claimToken,
      reply_bodies: null,
      failure_message: error instanceof Error ? error.message.slice(0, 200) : "provider failure",
    })
    if (failureFinalizeError) console.error("Could not finalize failed social enhancement claim", failureFinalizeError)
    return NextResponse.json({ ok: true, count: guaranteed?.length ?? 3, enhanced: false })
  }

  // Once the provider has returned content, never release this claim for another paid
  // attempt. Retry only the idempotent database completion; if DB stays unavailable,
  // leave it processing so a replay cannot incur a second provider charge.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: finished, error: finishError } = await admin.rpc("finish_social_reply_enhancement", {
      target_post_id: body.postId,
      target_claim_token: claimToken,
      reply_bodies: replies,
      failure_message: null,
    })
    if (!finishError && finished) {
      return NextResponse.json({ ok: true, count: guaranteed?.length ?? 3, enhanced: true })
    }
  }
  console.error("Provider replies generated but database completion could not be recorded", { postId: body.postId })
  return NextResponse.json({ ok: true, count: guaranteed?.length ?? 3, enhanced: false })
}
