// Stripe → Supabase: keeps pro_subscriptions in step with Stripe.
// Stripe calls this; there's no user token, so every request is checked with the webhook signing secret.

import { createClient } from "npm:@supabase/supabase-js@2";
import { WEBHOOK_EVENTS, stripe, subscriptionRow, verifySignature } from "../_shared/stripe.ts";

const env = (k: string) => Deno.env.get(k);
const db = createClient(env("SUPABASE_URL")!, env("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const STRIPE_KEY = env("STRIPE_SECRET_KEY") ?? "";
const SIGNING_SECRET = env("STRIPE_WEBHOOK_SECRET") ?? "";

const handled = new Set<string>(WEBHOOK_EVENTS);

/** Which Supabase user a subscription belongs to: its metadata, or an earlier row for the same customer. */
async function userFor(sub: any, fallback?: string | null): Promise<string | null> {
  if (sub?.metadata?.user_id) return sub.metadata.user_id;
  if (fallback) return fallback;
  const customer = typeof sub?.customer === "string" ? sub.customer : sub?.customer?.id;
  if (!customer) return null;
  const { data } = await db.from("pro_subscriptions").select("user_id").eq("stripe_customer_id", customer).maybeSingle();
  return data?.user_id ?? null;
}

async function save(sub: any, userHint?: string | null) {
  const userId = await userFor(sub, userHint);
  if (!userId) {
    console.error(JSON.stringify({ webhook: "no_user", subscription: sub?.id }));
    return;
  }
  const row = { user_id: userId, ...subscriptionRow(sub) };
  const { error } = await db.from("pro_subscriptions").upsert(row, { onConflict: "user_id" });
  if (error) throw new Error(`database error ${error.code}: ${error.message}`);
  console.log(JSON.stringify({ webhook: "saved", user: userId, status: row.status, plan: row.plan }));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const payload = await req.text();
  if (!(await verifySignature(payload, req.headers.get("stripe-signature"), SIGNING_SECRET))) {
    return new Response("Bad signature", { status: 400 });
  }
  const event = JSON.parse(payload);
  if (!handled.has(event.type)) return new Response("ignored", { status: 200 });

  try {
    const obj = event.data?.object;
    if (event.type === "checkout.session.completed") {
      if (obj?.mode === "subscription" && obj.subscription) {
        // Fetch the subscription for its status, plan and billing dates.
        const sub = await stripe(STRIPE_KEY, "GET", `subscriptions/${obj.subscription}`);
        await save(sub, obj.client_reference_id ?? obj.metadata?.user_id);
      }
    } else {
      await save(obj);
    }
    return new Response("ok", { status: 200 });
  } catch (e) {
    // A 500 makes Stripe retry later, which is what we want for a temporary failure.
    console.error(JSON.stringify({ webhook: event.type, error: (e as Error).message }));
    return new Response("error", { status: 500 });
  }
});
