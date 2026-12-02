// Stripe helpers shared by the pro and stripe-webhook functions.
// Plain fetch + Web Crypto, no Stripe SDK, so it runs (and is tested) anywhere.

export type Plan = "monthly" | "yearly";

const STRIPE_API = "https://api.stripe.com/v1";

/** Stripe's API takes form-encoded bodies with bracketed keys: line_items[0][price]=... */
export function formEncode(obj: Record<string, unknown>, prefix = ""): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item !== null && typeof item === "object") parts.push(formEncode(item as Record<string, unknown>, `${key}[${i}]`));
        else parts.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    } else if (typeof v === "object") {
      parts.push(formEncode(v as Record<string, unknown>, key));
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.filter(Boolean).join("&");
}

export class StripeError extends Error {
  constructor(public status: number, message: string, public code?: string, public param?: string) { super(message); }
}

/** A customer ID Stripe doesn't know, e.g. one saved in test mode, now that the keys are live. */
export function isMissingCustomer(e: unknown): boolean {
  return e instanceof StripeError && e.code === "resource_missing" && (e.param === "customer" || /no such customer/i.test(e.message));
}

export async function stripe(secretKey: string, method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${STRIPE_API}/${path}`, {
    method,
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body: method === "POST" ? formEncode(body ?? {}) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new StripeError(res.status, json?.error?.message ?? `Stripe error ${res.status}`, json?.error?.code, json?.error?.param);
  return json;
}

/** The Checkout Session for a new subscription, tied to the Supabase user. */
export function checkoutParams(o: {
  userId: string; email?: string; customerId?: string | null; priceId: string; siteUrl: string;
}): Record<string, unknown> {
  const site = o.siteUrl.replace(/\/+$/, "");
  return {
    mode: "subscription",
    line_items: [{ price: o.priceId, quantity: 1 }],
    client_reference_id: o.userId,
    // Reuse the Stripe customer if they've subscribed before; otherwise Stripe makes one from the email.
    ...(o.customerId ? { customer: o.customerId } : o.email ? { customer_email: o.email } : {}),
    // On the subscription too, so every subscription event can be matched to the user.
    subscription_data: { metadata: { user_id: o.userId } },
    metadata: { user_id: o.userId },
    allow_promotion_codes: "true",
    success_url: `${site}/pro/welcome/`,
    cancel_url: `${site}/#pricing`,
  };
}

// ---------------------------------------------------------------- webhooks

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Checks the Stripe-Signature header (t=...,v1=...) against the raw body.
 * Rejects anything older than `toleranceSec`, so a captured request can't be replayed later.
 */
export async function verifySignature(payload: string, header: string | null, secret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): Promise<boolean> {
  if (!header || !secret) return false;
  const items = header.split(",").map((p) => p.trim().split("="));
  const t = Number(items.find(([k]) => k === "t")?.[1]);
  const sigs = items.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || !sigs.length || Math.abs(nowSec - t) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
  return sigs.some((s) => safeEqual(s, expected));
}

/** Stripe's subscription statuses → ours (the database only allows these five). */
export function mapStatus(s: string): "active" | "trialing" | "past_due" | "canceled" | "inactive" {
  if (s === "active" || s === "trialing" || s === "past_due" || s === "canceled") return s;
  return "inactive"; // incomplete, incomplete_expired, unpaid, paused
}

const iso = (sec: unknown) => (typeof sec === "number" && sec > 0 ? new Date(sec * 1000).toISOString() : null);

/**
 * A Stripe subscription → the pro_subscriptions row.
 * Newer Stripe API versions keep the billing period on the subscription item, older ones on the subscription.
 */
export function subscriptionRow(sub: any) {
  const item = sub?.items?.data?.[0];
  const interval = item?.price?.recurring?.interval ?? item?.plan?.interval;
  return {
    status: mapStatus(String(sub?.status ?? "")),
    current_period_start: iso(item?.current_period_start ?? sub?.current_period_start),
    current_period_end: iso(item?.current_period_end ?? sub?.current_period_end),
    stripe_customer_id: typeof sub?.customer === "string" ? sub.customer : sub?.customer?.id ?? null,
    stripe_subscription_id: sub?.id ?? null,
    plan: interval === "year" ? "yearly" : interval === "month" ? "monthly" : null,
    cancel_at_period_end: !!sub?.cancel_at_period_end,
    updated_at: new Date().toISOString(),
  };
}

/** The events the webhook handles. Add exactly these in Stripe's dashboard. */
export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const;
