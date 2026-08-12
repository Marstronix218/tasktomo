import { createClient } from "@supabase/supabase-js"
import { NextRequest, NextResponse } from "next/server"

export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !supabaseAnon || !serviceRole) {
    return NextResponse.json({ error: "Account deletion is temporarily unavailable" }, { status: 503 })
  }

  const authHeader = request.headers.get("authorization")
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  }
  const token = authHeader.slice("Bearer ".length).trim()
  if (!token) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const userClient = createClient(supabaseUrl, supabaseAnon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: userData, error: userError } = await userClient.auth.getUser(token)
  if (userError || !userData.user) return NextResponse.json({ error: "Invalid session" }, { status: 401 })

  const admin = createClient(supabaseUrl, serviceRole, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: profile, error: profileError } = await admin
    .from("user_profiles")
    .select("stripe_subscription_id, stripe_customer_id")
    .eq("user_id", userData.user.id)
    .maybeSingle()
  if (profileError) {
    console.error("Account deletion profile lookup failed", profileError)
    return NextResponse.json({ error: "Could not verify account billing" }, { status: 500 })
  }
  if (!profile) {
    // A missing profile provides no trustworthy billing mapping. Fail closed rather
    // than risk deleting an auth account while an unmapped subscription remains live.
    console.error("Account deletion blocked because billing profile is missing", { userId: userData.user.id })
    return NextResponse.json({ error: "Could not verify account billing; account was not deleted" }, { status: 409 })
  }

  const subscriptionId = profile.stripe_subscription_id
  if (subscriptionId) {
    const stripeSecret = process.env.STRIPE_SECRET_KEY
    if (!stripeSecret) {
      return NextResponse.json({ error: "Subscription cancellation is temporarily unavailable" }, { status: 503 })
    }
    try {
      const Stripe = (await import("stripe")).default
      const stripe = new Stripe(stripeSecret, { apiVersion: "2024-12-18.acacia" as any })
      const subscription = await stripe.subscriptions.retrieve(subscriptionId)
      const subscriptionCustomerId = typeof subscription.customer === "string"
        ? subscription.customer
        : subscription.customer.id
      let ownershipVerified = subscription.metadata?.user_id === userData.user.id
      if (!ownershipVerified && profile?.stripe_customer_id && subscriptionCustomerId === profile.stripe_customer_id) {
        const customer = await stripe.customers.retrieve(subscriptionCustomerId)
        ownershipVerified = !customer.deleted
          && Boolean(userData.user.email)
          && customer.email?.toLowerCase() === userData.user.email?.toLowerCase()
      }
      if (!ownershipVerified) {
        console.error("Account deletion rejected unverified Stripe subscription ownership", {
          userId: userData.user.id,
          subscriptionId,
        })
        return NextResponse.json({ error: "Could not verify subscription ownership; account was not deleted" }, { status: 409 })
      }
      await stripe.subscriptions.cancel(subscriptionId)
    } catch (error) {
      console.error("Account deletion subscription cancellation failed", error)
      return NextResponse.json({ error: "Could not cancel subscription; account was not deleted" }, { status: 502 })
    }
  }

  const { error: deleteError } = await admin.auth.admin.deleteUser(userData.user.id)
  if (deleteError) {
    console.error("Account deletion failed", deleteError)
    return NextResponse.json({ error: "Could not delete account" }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
