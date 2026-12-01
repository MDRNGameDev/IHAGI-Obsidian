import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BadRequest, MAX_TOKENS, anthropicBody, anthropicError, isActive, limitMessage, limitsFrom, parseChat, parseStart, periodFor, usageJson, withHistoryCache,
} from "../supabase/functions/pro/logic.ts";

const RUN = "3f2b8a1e-6c1d-4f7a-9b2e-0a1b2c3d4e5f";

test("limits come from env, with safe defaults", () => {
  assert.deepEqual(limitsFrom(() => undefined), { interviews: 4, aiRuns: 20 });
  const env: Record<string, string> = { PRO_INTERVIEWS_PER_MONTH: "15", PRO_AI_RUNS_PER_MONTH: "oops" };
  assert.deepEqual(limitsFrom((k) => env[k]), { interviews: 15, aiRuns: 20 });
});

test("only active or trialing subscriptions count", () => {
  assert.equal(isActive(null), false);
  for (const status of ["active", "trialing"]) assert.equal(isActive({ status, current_period_start: null, current_period_end: null }), true);
  for (const status of ["past_due", "canceled", "inactive"]) assert.equal(isActive({ status, current_period_start: null, current_period_end: null }), false);
});

test("usage periods: Stripe's period, rolled forward, or the calendar month", () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const stripe = periodFor({ status: "active", current_period_start: "2026-11-08T00:00:00Z", current_period_end: "2026-12-08T00:00:00Z" }, now);
  assert.equal(stripe.start.toISOString(), "2026-11-08T00:00:00.000Z");
  assert.equal(stripe.end.toISOString(), "2026-12-08T00:00:00.000Z");

  // Stale period (webhook missed a renewal): monthly windows from the start
  const rolled = periodFor({ status: "active", current_period_start: "2026-08-15T00:00:00Z", current_period_end: "2026-09-15T00:00:00Z" }, now);
  assert.equal(rolled.start.toISOString(), "2026-11-15T00:00:00.000Z");
  assert.equal(rolled.end.toISOString(), "2026-12-15T00:00:00.000Z");

  // Yearly plan: monthly windows inside the year, on the subscription's day of the month
  const yearly = { status: "active", current_period_start: "2026-03-10T00:00:00Z", current_period_end: "2027-03-10T00:00:00Z" };
  const y = periodFor(yearly, now);
  assert.equal(y.start.toISOString(), "2026-11-10T00:00:00.000Z");
  assert.equal(y.end.toISOString(), "2026-12-10T00:00:00.000Z");
  const y2 = periodFor(yearly, new Date("2026-03-20T00:00:00Z"));
  assert.equal(y2.start.toISOString(), "2026-03-10T00:00:00.000Z");
  assert.equal(y2.end.toISOString(), "2026-04-10T00:00:00.000Z");

  // Month-end anchors clamp (Jan 31 -> Feb 28)
  const clamp = periodFor({ status: "active", current_period_start: "2027-01-31T00:00:00Z", current_period_end: null }, new Date("2027-02-10T00:00:00Z"));
  assert.equal(clamp.start.toISOString(), "2027-01-31T00:00:00.000Z");
  assert.equal(clamp.end.toISOString(), "2027-02-28T00:00:00.000Z");

  // Hand-made test subscription with no dates: the calendar month
  const cal = periodFor({ status: "active", current_period_start: null, current_period_end: null }, now);
  assert.equal(cal.start.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(cal.end.toISOString(), "2026-12-01T00:00:00.000Z");
});

test("the usage reply matches what the plugin parses", () => {
  const body = usageJson({ interviews: 10, aiRuns: 40 }, { interviews: 3, aiRuns: 12 }, { end: new Date("2026-12-08T00:00:00Z") });
  assert.deepEqual(body, { interviews: { used: 3, limit: 10 }, ai_runs: { used: 12, limit: 40 }, resets_at: "2026-12-08T00:00:00.000Z" });
  assert.match(limitMessage("interview", 10, new Date("2026-12-08T00:00:00Z"), new Date("2026-11-27T10:00:00Z")), /all 10 new game interviews this month\. They reset in 11 days/);
});

test("request parsing: run ids, token caps and required fields", () => {
  assert.deepEqual(parseStart({ kind: "ai_run" }), { kind: "ai_run" });
  assert.throws(() => parseStart({ kind: "free" }), BadRequest);

  const base = { system: "S", messages: [{ role: "user", content: "hi" }] };
  assert.throws(() => parseChat({ ...base, task: "interview" }), /run_id is required/);
  assert.throws(() => parseChat({ ...base, task: "interview", run_id: "not-a-uuid" }), /run_id is required/);
  const c = parseChat({ ...base, task: "interview", run_id: RUN, max_tokens: 999999, force_tool: "finish", tools: [{ name: "finish" }] });
  assert.equal(c.maxTokens, MAX_TOKENS.interview);
  assert.equal(c.runId, RUN);
  const s = parseChat({ ...base, task: "summary" }); // summaries don't need a run
  assert.equal(s.maxTokens, MAX_TOKENS.summary);
  assert.throws(() => parseChat({ task: "summary", messages: [] , system: "S"}), /messages/);
  assert.throws(() => parseChat({ task: "summary", messages: base.messages }), /system/);
});

test("the Anthropic body: server-picked model, prompt and history caching", () => {
  const msgs = [{ role: "user", content: "a" }, { role: "assistant", content: [{ type: "text", text: "b" }] }];
  const b: any = anthropicBody(parseChat({ task: "interview", run_id: RUN, system: "S", messages: msgs, tools: [{ name: "t" }], force_tool: "t", max_tokens: 100, model: "claude-opus-5-5" }));
  assert.equal(b.model, "claude-sonnet-5-5"); // the client can't choose
  assert.equal(b.max_tokens, 100);
  assert.deepEqual(b.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(b.tool_choice, { type: "tool", name: "t" });
  assert.deepEqual(b.messages[1].content[0].cache_control, { type: "ephemeral" });
  assert.equal((msgs[1].content as any[])[0].cache_control, undefined); // input untouched
  assert.equal((anthropicBody(parseChat({ task: "summary", system: "S", messages: [msgs[0]] })) as any).model, "claude-haiku-5-5");
  assert.equal(withHistoryCache([msgs[0]])[0], msgs[0]);
});

test("Anthropic errors become readable messages", () => {
  assert.equal(anthropicError(529, {}).status, 503);
  assert.match(anthropicError(400, { error: { message: "prompt is too long" } }).message, /prompt is too long/);
  assert.equal(anthropicError(500, {}).status, 502);
});
