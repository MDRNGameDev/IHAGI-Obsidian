// I Have a Game Idea: the Pro server (a Supabase Edge Function).
//
//   GET  /pro/usage  -> this month's usage meters
//   POST /pro/start  -> counts a new interview or Deepen/Update run, returns its run_id
//   POST /pro/chat   -> runs one Claude request for the plugin
//   POST /pro/checkout -> a Stripe Checkout link for the monthly or yearly plan
//   POST /pro/portal   -> a Stripe link to manage, switch or cancel the subscription
//
// Every request needs the signed-in user's access token (Authorization: Bearer ...).
// Game content passes through to Anthropic and is never stored or logged here.

import { createClient } from "npm:@supabase/supabase-js@2";
import {
  BadRequest, MAX_BODY_BYTES, anthropicBody, anthropicError, isActive, limitMessage, limitsFrom, parseChat, parseStart, periodFor,
  usageJson, type RunKind, type Subscription,
} from "./logic.ts";
import { StripeError, checkoutParams, isMissingCustomer, stripe, type Plan } from "../_shared/stripe.ts";

const env = (k: string) => Deno.env.get(k);
const SUPABASE_URL = env("SUPABASE_URL")!;
const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY")!;
const ANTHROPIC_KEY = env("ANTHROPIC_API_KEY");
const STRIPE_KEY = env("STRIPE_SECRET_KEY");
const PRICES: Record<Plan, string | undefined> = { monthly: env("STRIPE_PRICE_MONTHLY"), yearly: env("STRIPE_PRICE_YEARLY") };
const SITE_URL = env("SITE_URL");

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
const fail = (status: number, message: string, extra: Record<string, unknown> = {}) => json(status, { error: { message }, ...extra });

class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

/** A database error: logged with its code (no user content), and the code is added to the message. */
function dbError(where: string, error: { code?: string; message?: string }, message: string): HttpError {
  console.error(JSON.stringify({ db: where, code: error.code, error: error.message }));
  return new HttpError(500, `${message}${error.code ? ` (database error ${error.code})` : ""}`);
}

async function userFrom(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Sign in to Pro in the plugin's settings.");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "Your sign-in has expired. Sign in again in the plugin's settings.");
  return data.user;
}

type SubscriptionRow = Subscription & { plan: Plan | null; cancel_at_period_end: boolean; stripe_customer_id: string | null };

async function subscriptionFor(userId: string): Promise<SubscriptionRow | null> {
  const { data, error } = await db
    .from("pro_subscriptions")
    .select("status, current_period_start, current_period_end, plan, cancel_at_period_end, stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw dbError("pro_subscriptions", error, "Couldn't check your subscription. Try again.");
  return data;
}

async function countRuns(userId: string, kind: RunKind, since: Date): Promise<number> {
  const { count, error } = await db
    .from("pro_runs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("kind", kind)
    .gte("created_at", since.toISOString());
  if (error) throw dbError("pro_runs", error, "Couldn't read your usage. Try again.");
  return count ?? 0;
}

async function usageFor(userId: string, sub: Subscription | null) {
  const period = periodFor(sub);
  const [interviews, aiRuns] = await Promise.all([countRuns(userId, "interview", period.start), countRuns(userId, "ai_run", period.start)]);
  return { period, body: usageJson(limitsFrom(env), { interviews, aiRuns }, period) };
}

async function readJson(req: Request): Promise<any> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BODY_BYTES) throw new HttpError(413, "This request is too large.");
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, "This request is too large.");
  try { return JSON.parse(text || "{}"); } catch { throw new HttpError(400, "The request wasn't valid JSON."); }
}

// ---------------------------------------------------------------- routes

async function usage(req: Request) {
  const user = await userFrom(req);
  const sub = await subscriptionFor(user.id);
  const { body } = await usageFor(user.id, sub);
  return json(200, {
    active: isActive(sub),
    status: sub?.status ?? "none",
    plan: sub?.plan ?? null,
    cancel_at_period_end: !!sub?.cancel_at_period_end,
    renews_at: sub?.current_period_end ?? null,
    ...body,
  });
}

function stripeReady(): string {
  if (!STRIPE_KEY) throw new HttpError(500, "Payments aren't set up on the server yet (missing STRIPE_SECRET_KEY).");
  if (!SITE_URL || !/^https:\/\/[^\s/]+\.[^\s]+/.test(SITE_URL) || /YOUR-DOMAIN/i.test(SITE_URL)) {
    throw new HttpError(500, `SITE_URL on the server must be your website's full https address (it's "${SITE_URL ?? ""}").`);
  }
  return STRIPE_KEY;
}

async function checkout(req: Request) {
  const key = stripeReady();
  const user = await userFrom(req);
  const body = await readJson(req);
  const plan: Plan = body?.plan === "yearly" ? "yearly" : "monthly";
  const price = PRICES[plan];
  if (!price) throw new HttpError(500, `The ${plan} plan isn't set up on the server yet (missing STRIPE_PRICE_${plan.toUpperCase()}).`);
  if (!price.startsWith("price_")) throw new HttpError(500, `STRIPE_PRICE_${plan.toUpperCase()} must be a price ID (price_...), not "${price.slice(0, 5)}...".`);
  const sub = await subscriptionFor(user.id);
  if (isActive(sub)) throw new HttpError(409, "You're already on Pro. Use Manage subscription to switch plans.");
  const open = (customerId: string | null | undefined) => stripe(key, "POST", "checkout/sessions", checkoutParams({
    userId: user.id, email: user.email, customerId, priceId: price, siteUrl: SITE_URL!,
  }));
  try {
    let session;
    try {
      session = await open(sub?.stripe_customer_id);
    } catch (e) {
      // The saved customer is from the other Stripe mode (test vs live) or was deleted: forget it, start fresh.
      if (!sub?.stripe_customer_id || !isMissingCustomer(e)) throw e;
      await forgetCustomer(user.id);
      session = await open(null);
    }
    return json(200, { url: session.url });
  } catch (e) {
    const msg = (e as Error).message;
    console.error(JSON.stringify({ route: "checkout", error: msg }));
    // Stripe's reason (e.g. "No such price") helps fix setup problems; it holds no secrets.
    throw new HttpError(502, `Couldn't open the payment page. Stripe said: ${msg}`);
  }
}

async function forgetCustomer(userId: string): Promise<void> {
  const { error } = await db.from("pro_subscriptions").update({ stripe_customer_id: null }).eq("user_id", userId);
  if (error) throw dbError("pro_subscriptions", error, "Couldn't update your subscription. Try again.");
}

async function portal(req: Request) {
  const key = stripeReady();
  const user = await userFrom(req);
  const sub = await subscriptionFor(user.id);
  if (!sub?.stripe_customer_id) throw new HttpError(404, "There's no subscription to manage yet.");
  try {
    const session = await stripe(key, "POST", "billing_portal/sessions", { customer: sub.stripe_customer_id, return_url: `${SITE_URL!.replace(/\/+$/, "")}/pro/welcome/` });
    return json(200, { url: session.url });
  } catch (e) {
    if (isMissingCustomer(e)) {
      await forgetCustomer(user.id);
      throw new HttpError(404, "There's no subscription to manage yet.");
    }
    const msg = e instanceof StripeError ? e.message : (e as Error).message;
    console.error(JSON.stringify({ route: "portal", error: msg }));
    throw new HttpError(502, `Couldn't open subscription management. Stripe said: ${msg}`);
  }
}

async function start(req: Request) {
  const user = await userFrom(req);
  const { kind } = parseStart(await readJson(req));
  const sub = await subscriptionFor(user.id);
  if (!isActive(sub)) throw new HttpError(402, "Your Pro subscription isn't active.");
  const limits = limitsFrom(env);
  const period = periodFor(sub);
  const limit = kind === "interview" ? limits.interviews : limits.aiRuns;
  const { data, error } = await db.rpc("start_pro_run", { p_user: user.id, p_kind: kind, p_limit: limit, p_since: period.start.toISOString() });
  if (error) throw dbError("start_pro_run", error, "Couldn't start this run. Try again.");
  const row = Array.isArray(data) ? data[0] : data;
  const { body } = await usageFor(user.id, sub);
  if (!row?.run_id) throw new HttpError(429, limitMessage(kind, limit, period.end), { usage: body });
  return json(200, { run_id: row.run_id, usage: body });
}

async function chat(req: Request) {
  if (!ANTHROPIC_KEY) throw new HttpError(500, "The Pro server isn't set up yet (missing Anthropic key).");
  const user = await userFrom(req);
  const body = parseChat(await readJson(req));
  const sub = await subscriptionFor(user.id);
  if (!isActive(sub)) throw new HttpError(402, "Your Pro subscription isn't active.");
  if (body.runId) {
    const { data, error } = await db.from("pro_runs").select("id").eq("id", body.runId).eq("user_id", user.id).maybeSingle();
    if (error) throw dbError("pro_runs", error, "Couldn't check this run. Try again.");
    if (!data) throw new HttpError(403, "This interview wasn't started on Pro. Start it again.");
  }

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(anthropicBody(body)),
  });
  const out = await res.json().catch(() => null);
  // Log sizes and token counts only. Never the request or reply content.
  console.log(JSON.stringify({
    route: "chat", user: user.id, task: body.task, status: res.status,
    in: out?.usage?.input_tokens, cache_read: out?.usage?.cache_read_input_tokens, cache_write: out?.usage?.cache_creation_input_tokens, out: out?.usage?.output_tokens,
  }));
  if (!res.ok) {
    const e = anthropicError(res.status, out);
    throw new HttpError(e.status, e.message);
  }
  return json(200, { content: out.content, stop_reason: out.stop_reason });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const route = new URL(req.url).pathname.split("/").filter(Boolean).pop();
  try {
    if (route === "usage" && req.method === "GET") return await usage(req);
    if (route === "start" && req.method === "POST") return await start(req);
    if (route === "chat" && req.method === "POST") return await chat(req);
    if (route === "checkout" && req.method === "POST") return await checkout(req);
    if (route === "portal" && req.method === "POST") return await portal(req);
    return fail(404, "Not found.");
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message, e.extra);
    if (e instanceof BadRequest) return fail(400, e.message);
    console.error(JSON.stringify({ route, error: (e as Error).message }));
    return fail(500, "Something went wrong on the Pro server. Try again.");
  }
});
