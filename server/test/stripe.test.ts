import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { checkoutParams, formEncode, isMissingCustomer, mapStatus, StripeError, subscriptionRow, verifySignature, WEBHOOK_EVENTS } from "../supabase/functions/_shared/stripe.ts";

test("form encoding matches Stripe's bracket style", () => {
  const body = formEncode({ mode: "subscription", line_items: [{ price: "price_1", quantity: 1 }], subscription_data: { metadata: { user_id: "u 1" } }, skip: undefined });
  assert.equal(decodeURIComponent(body), "mode=subscription&line_items[0][price]=price_1&line_items[0][quantity]=1&subscription_data[metadata][user_id]=u 1");
});

test("checkout: tied to the user, reuses the customer, returns to the site", () => {
  const p: any = checkoutParams({ userId: "u1", email: "a@b.co", priceId: "price_m", siteUrl: "https://site.test/" });
  assert.equal(p.client_reference_id, "u1");
  assert.equal(p.customer_email, "a@b.co");
  assert.deepEqual(p.subscription_data, { metadata: { user_id: "u1" } });
  assert.equal(p.success_url, "https://site.test/pro/welcome/");
  assert.equal(p.cancel_url, "https://site.test/#pricing");
  const again: any = checkoutParams({ userId: "u1", email: "a@b.co", customerId: "cus_9", priceId: "price_y", siteUrl: "https://site.test" });
  assert.equal(again.customer, "cus_9");
  assert.equal(again.customer_email, undefined); // Stripe rejects both at once
});

test("webhook signatures: valid, tampered, stale", async () => {
  const secret = "whsec_test";
  const payload = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated" });
  const t = 1_800_000_000;
  const sig = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  assert.equal(await verifySignature(payload, `t=${t},v1=${sig}`, secret, t + 10), true);
  assert.equal(await verifySignature(payload + " ", `t=${t},v1=${sig}`, secret, t + 10), false);
  assert.equal(await verifySignature(payload, `t=${t},v1=${sig}`, "whsec_other", t + 10), false);
  assert.equal(await verifySignature(payload, `t=${t},v1=${sig}`, secret, t + 600), false); // replayed too late
  assert.equal(await verifySignature(payload, null, secret, t), false);
});

test("subscriptions map to the database row (new and old Stripe API shapes)", () => {
  const newer = subscriptionRow({
    id: "sub_1", status: "active", customer: "cus_1", cancel_at_period_end: true,
    items: { data: [{ current_period_start: 1_798_761_600, current_period_end: 1_830_297_600, price: { recurring: { interval: "year" } } }] },
  });
  assert.equal(newer.status, "active");
  assert.equal(newer.plan, "yearly");
  assert.equal(newer.cancel_at_period_end, true);
  assert.equal(newer.current_period_start, "2027-01-01T00:00:00.000Z");
  assert.equal(newer.stripe_customer_id, "cus_1");
  const older = subscriptionRow({ id: "sub_2", status: "past_due", customer: { id: "cus_2" }, current_period_start: 1_798_761_600, current_period_end: 1_801_440_000, items: { data: [{ plan: { interval: "month" } }] } });
  assert.equal(older.plan, "monthly");
  assert.equal(older.stripe_customer_id, "cus_2");
  assert.equal(older.current_period_end, "2027-02-01T00:00:00.000Z");
  for (const s of ["incomplete", "incomplete_expired", "unpaid", "paused"]) assert.equal(mapStatus(s), "inactive");
  assert.equal(mapStatus("canceled"), "canceled");
  assert.deepEqual([...WEBHOOK_EVENTS], ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]);
});

test("a customer Stripe doesn't know (e.g. saved in test mode) is spotted", () => {
  assert.equal(isMissingCustomer(new StripeError(400, "No such customer: 'cus_ViDQ8cV6eaDrfO'", "resource_missing", "customer")), true);
  assert.equal(isMissingCustomer(new StripeError(400, "No such price: 'price_x'", "resource_missing", "line_items[0][price]")), false);
  assert.equal(isMissingCustomer(new Error("No such customer")), false);
});
