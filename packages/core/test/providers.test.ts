import { test } from "node:test";
import assert from "node:assert/strict";
import { OpenAICompatProvider, toOpenAIMessages, fromOpenAIMessage } from "../src/ai/openai-compat.ts";
import { AnthropicProvider, makeProvider, modelFor, withHistoryCache, listModels, providerProblem, providerModel, providerBaseUrl, type ProviderSettings } from "../src/ai/providers.ts";
import { ProviderError, type HttpClient, type Message } from "../src/ai/types.ts";
import { migrateSettings } from "../../obsidian/src/settings.ts";

const settings = (o: Partial<ProviderSettings> = {}): ProviderSettings => ({
  plan: "free", freeMode: "ai", provider: "anthropic", apiKeys: {}, models: {}, baseUrls: {}, fastSummaries: true, ...o,
});

/** Records the last request and answers with a canned response. */
function fakeHttp(reply: { status: number; json: any } | (() => never)) {
  const calls: { method: string; url: string; headers: Record<string, string>; body?: any }[] = [];
  const answer = async () => (typeof reply === "function" ? reply() : reply);
  const http: HttpClient = {
    async postJson(url, headers, body) { calls.push({ method: "POST", url, headers, body }); return answer(); },
    async getJson(url, headers) { calls.push({ method: "GET", url, headers }); return answer(); },
  };
  return { http, calls };
}

const history: Message[] = [
  { role: "user", content: "Here's my braindump" },
  {
    role: "assistant",
    content: [
      { type: "text", text: "Let me ask." },
      { type: "tool_use", id: "tu_1", name: "ask_questions", input: { questions: [{ q: "Genre?" }] } },
      { type: "tool_use", id: "tu_2", name: "update_tracker", input: { current: "1 Overview" } },
    ],
  },
  {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "tu_1", content: "Roguelike" },
      { type: "tool_result", tool_use_id: "tu_2", content: "bad input", is_error: true },
      { type: "text", text: "Also, it's co-op." },
    ],
  },
];

test("content blocks become OpenAI messages, with tool results straight after their calls", () => {
  const out = toOpenAIMessages("SYSTEM", history);
  assert.deepEqual(out.map((m) => m.role), ["system", "user", "assistant", "tool", "tool", "user"]);
  const a = out[2] as any;
  assert.equal(a.content, "Let me ask.");
  assert.equal(a.tool_calls.length, 2);
  assert.deepEqual(a.tool_calls[0], { id: "tu_1", type: "function", function: { name: "ask_questions", arguments: JSON.stringify({ questions: [{ q: "Genre?" }] }) } });
  assert.deepEqual(out[3], { role: "tool", tool_call_id: "tu_1", content: "Roguelike" });
  assert.deepEqual(out[4], { role: "tool", tool_call_id: "tu_2", content: "Error: bad input" });
  assert.deepEqual(out[5], { role: "user", content: "Also, it's co-op." });
});

test("an assistant turn with only tool calls sends null content", () => {
  const out = toOpenAIMessages("S", [{ role: "assistant", content: [{ type: "tool_use", id: "x", name: "finish", input: {} }] }]);
  assert.equal((out[1] as any).content, null);
});

test("OpenAI replies become content blocks", () => {
  const r = fromOpenAIMessage(
    { content: "Thinking", tool_calls: [{ id: "call_9", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] },
    "tool_calls", "OpenAI",
  );
  assert.equal(r.stopReason, "tool_use");
  assert.deepEqual(r.content, [{ type: "text", text: "Thinking" }, { type: "tool_use", id: "call_9", name: "finish", input: { summary: "done" } }]);

  // Some local servers send arguments as an object, leave out the id, or say "stop" even with tool calls.
  const loose = fromOpenAIMessage({ content: null, tool_calls: [{ function: { name: "finish", arguments: { summary: "ok" } } }] }, "stop", "Ollama");
  assert.equal(loose.stopReason, "tool_use");
  const call = loose.content[0] as any;
  assert.equal(call.type, "tool_use");
  assert.ok(call.id);
  assert.deepEqual(call.input, { summary: "ok" });

  assert.equal(fromOpenAIMessage({ content: "hi" }, "length", "X").stopReason, "max_tokens");
  assert.equal(fromOpenAIMessage({ content: "hi" }, "stop", "X").stopReason, "end_turn");
  assert.throws(() => fromOpenAIMessage({ tool_calls: [{ id: "a", function: { name: "f", arguments: "{oops" } }] }, "tool_calls", "X"), ProviderError);
});

test("the request body: tools, forced tool, token parameter, auth", async () => {
  const { http, calls } = fakeHttp({ status: 200, json: { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] } });
  const p = new OpenAICompatProvider(http, { label: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "sk-1", model: "gpt-x", tokensParam: "max_completion_tokens" });
  const res = await p.chat({ system: "S", messages: [{ role: "user", content: "hi" }], tools: [{ name: "finish", description: "Finish", input_schema: { type: "object" } }], forceTool: "finish", maxTokens: 123 });
  assert.deepEqual(res, { content: [{ type: "text", text: "ok" }], stopReason: "end_turn" });
  const c = calls[0];
  assert.equal(c.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(c.headers.authorization, "Bearer sk-1");
  assert.equal(c.body.model, "gpt-x");
  assert.equal(c.body.max_completion_tokens, 123);
  assert.equal(c.body.max_tokens, undefined);
  assert.deepEqual(c.body.tools, [{ type: "function", function: { name: "finish", description: "Finish", parameters: { type: "object" } } }]);
  assert.deepEqual(c.body.tool_choice, { type: "function", function: { name: "finish" } });
});

test("readable errors: bad key, missing model, local server down", async () => {
  const opts = { label: "OpenAI", baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "m" };
  const req = { system: "S", messages: [], tools: [] };
  await assert.rejects(new OpenAICompatProvider(fakeHttp({ status: 401, json: {} }).http, opts).chat(req), /API key was rejected/);
  await assert.rejects(new OpenAICompatProvider(fakeHttp({ status: 404, json: { error: { message: "nope" } } }).http, opts).chat(req), /couldn't find the model "m"/);
  await assert.rejects(new OpenAICompatProvider(fakeHttp({ status: 400, json: { error: { message: "tools are not supported" } } }).http, opts).chat(req), /may not support tool calling/);
  const down = fakeHttp(() => { throw new Error("ECONNREFUSED"); });
  await assert.rejects(new OpenAICompatProvider(down.http, { ...opts, label: "Ollama", baseUrl: "http://localhost:11434/v1", local: true }).chat(req), /Make sure it's running/);
});

test("makeProvider picks the right provider and settings", () => {
  const { http } = fakeHttp({ status: 200, json: {} });
  assert.ok(makeProvider(http, settings({ apiKeys: { anthropic: "a" } }), { mode: "ai", kind: "new", title: "T" }) instanceof AnthropicProvider);
  const o = makeProvider(http, settings({ provider: "openrouter", apiKeys: { openrouter: "k" }, models: { openrouter: "x/y" } }), { mode: "ai", kind: "new", title: "T" });
  assert.ok(o instanceof OpenAICompatProvider);
  assert.equal(o.label, "OpenRouter");
  assert.equal(makeProvider(http, settings({ provider: "openai" }), { mode: "static", kind: "new", title: "T" }).constructor.name, "ScriptedProvider");
});

test("providerProblem: key, model and address checks per provider", () => {
  assert.match(providerProblem(settings())!, /Anthropic \(Claude\) API key/);
  assert.equal(providerProblem(settings({ apiKeys: { anthropic: "k" } })), null);
  assert.equal(providerModel(settings()), "claude-sonnet-5-5");
  assert.match(providerProblem(settings({ provider: "openai", apiKeys: { openai: "k" } }))!, /Pick a model for OpenAI/);
  assert.equal(providerProblem(settings({ provider: "openai", apiKeys: { openai: "k" }, models: { openai: "gpt-x" } })), null);
  assert.equal(providerProblem(settings({ provider: "gemini", apiKeys: { gemini: "k" } })), null); // has a default model
  assert.match(providerProblem(settings({ provider: "ollama" }))!, /model/); // no key needed, but a model is
  assert.equal(providerProblem(settings({ provider: "ollama", models: { ollama: "llama" } })), null);
  assert.match(providerProblem(settings({ provider: "custom", models: { custom: "m" } }))!, /API address/);
  assert.equal(providerBaseUrl(settings({ provider: "ollama", baseUrls: { ollama: "http://10.0.0.5:11434/v1/" } })), "http://10.0.0.5:11434/v1");
  // A base URL override is ignored for providers with a fixed address
  assert.equal(providerBaseUrl(settings({ provider: "openai", baseUrls: { openai: "https://evil.example" } })), "https://api.openai.com/v1");
});

test("listModels reads /models and tidies Gemini ids", async () => {
  const { http, calls } = fakeHttp({ status: 200, json: { data: [{ id: "models/gemini-b" }, { id: "models/gemini-a" }] } });
  const models = await listModels(http, settings({ provider: "gemini", apiKeys: { gemini: "k" } }));
  assert.deepEqual(models.map((m) => m.id), ["gemini-a", "gemini-b"]);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/models");
  assert.equal(calls[0].headers.authorization, "Bearer k");
  assert.equal((await listModels(http, settings())).length, 3); // Claude: fixed list, no request
  await assert.rejects(listModels(http, settings({ provider: "openai" })), /API key first/);
});

test("old settings (one Claude key) migrate to per-provider keys", () => {
  const s = migrateSettings({ apiKey: "sk-ant-1", model: "claude-opus-5-5", projectsFolder: "Ideas" });
  assert.equal(s.freeMode, "ai");
  assert.equal(s.provider, "anthropic");
  assert.deepEqual(s.apiKeys, { anthropic: "sk-ant-1" });
  assert.deepEqual(s.models, { anthropic: "claude-opus-5-5" });
  assert.equal((s as any).apiKey, undefined);
  assert.equal(s.projectsFolder, "Ideas");
  const fresh = migrateSettings(undefined);
  assert.equal(fresh.freeMode, "static");
  fresh.apiKeys.openai = "x";
  assert.deepEqual(migrateSettings(null).apiKeys, {}); // defaults weren't mutated
});

test("summaries use Claude Haiku; the interview keeps the chosen model", async () => {
  const s = settings({ apiKeys: { anthropic: "k" }, models: { anthropic: "claude-opus-5-5" } });
  assert.equal(modelFor(s, "interview"), "claude-opus-5-5");
  assert.equal(modelFor(s, "summary"), "claude-haiku-5-5");
  assert.equal(modelFor({ ...s, fastSummaries: false }, "summary"), "claude-opus-5-5");
  // Providers without a fast model use the chosen model for everything
  assert.equal(modelFor(settings({ provider: "openai", models: { openai: "gpt-x" } }), "summary"), "gpt-x");

  const { http, calls } = fakeHttp({ status: 200, json: { content: [], stop_reason: "end_turn" } });
  await makeProvider(http, s, { mode: "ai", task: "summary", kind: "new", title: "T" }).chat({ system: "S", messages: [{ role: "user", content: "x" }], tools: [] });
  await makeProvider(http, s, { mode: "ai", kind: "new", title: "T" }).chat({ system: "S", messages: [{ role: "user", content: "x" }], tools: [] });
  assert.deepEqual(calls.map((c) => c.body.model), ["claude-haiku-5-5", "claude-opus-5-5"]);
});

test("Claude requests cache the conversation so far, without changing the session's history", async () => {
  // One message: nothing to reuse, so no breakpoint (a cache write costs more than a plain read)
  const one: Message[] = [{ role: "user", content: "braindump" }];
  assert.equal(withHistoryCache(one), one);

  const cached = withHistoryCache(history) as any[];
  assert.equal(cached.length, history.length);
  const last = cached[cached.length - 1].content;
  assert.deepEqual(last[last.length - 1].cache_control, { type: "ephemeral" });
  assert.equal(last.filter((b: any) => b.cache_control).length, 1);
  // Earlier messages and the original history are untouched
  assert.equal(cached[0], history[0]);
  assert.equal((history[2].content as any[]).some((b) => b.cache_control), false);

  // A plain-string last message becomes a text block with the breakpoint
  const str = withHistoryCache([{ role: "user", content: "a" }, { role: "assistant", content: "b" }]) as any[];
  assert.deepEqual(str[1].content, [{ type: "text", text: "b", cache_control: { type: "ephemeral" } }]);

  const { http, calls } = fakeHttp({ status: 200, json: { content: [], stop_reason: "end_turn" } });
  await new AnthropicProvider(http, "k", "claude-sonnet-5-5").chat({ system: "S", messages: history, tools: [] });
  const sent = calls[0].body;
  assert.deepEqual(sent.system[0].cache_control, { type: "ephemeral" });
  const sentLast = sent.messages[sent.messages.length - 1].content;
  assert.deepEqual(sentLast[sentLast.length - 1].cache_control, { type: "ephemeral" });
});

test("Pro usage: parsing, meters, reset labels and limit checks", async () => {
  const { parseProUsage, emptyProUsage, remaining, fraction, resetLabel, limitProblem, PRO_LIMITS } = await import("../src/ai/usage.ts");
  const now = new Date("2026-11-26T12:00:00Z");
  const u = parseProUsage({ interviews: { used: 3, limit: 10 }, ai_runs: { used: 40, limit: 40 }, resets_at: "2026-12-08T00:00:00Z" }, now);
  assert.deepEqual(u.interviews, { used: 3, limit: 10 });
  assert.equal(remaining(u.interviews), 7);
  assert.equal(fraction(u.interviews), 0.3);
  assert.equal(resetLabel(u.resetsAt, now), "Resets in 12 days");
  assert.equal(resetLabel("2026-11-27T06:00:00Z", now), "Resets tomorrow");
  assert.equal(resetLabel(null, now), "");

  assert.equal(limitProblem(u, "interview", now), null);
  assert.match(limitProblem(u, "aiRun", now)!, /all 40 Deepen and Update idea runs this month\. They reset in 12 days\./);
  assert.equal(limitProblem(u, "free", now), null); // Extract, Regenerate, resuming

  // Bad or missing numbers: the plan's limits, nothing used, no reset date
  const junk = parseProUsage({ interviews: { used: "x", limit: -1 }, resets_at: "soon" }, now);
  assert.deepEqual(junk.interviews, { used: 0, limit: PRO_LIMITS.interviews });
  assert.deepEqual(junk.aiRuns, { used: 0, limit: PRO_LIMITS.aiRuns });
  assert.equal(junk.resetsAt, null);
  assert.equal(remaining(emptyProUsage(now).interviews), PRO_LIMITS.interviews);
  assert.equal(fraction({ used: 12, limit: 10 }), 1);
});

test("Pro: the provider calls our server with the user's token and run", async () => {
  const { ProProvider, proStartRun, proFetchUsage, PRO_API, ProError } = await import("../src/ai/providers.ts");
  const { http, calls } = fakeHttp({ status: 200, json: { content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" } });
  const p = new ProProvider(http, "interview", { getToken: async () => "tok", runId: "run-1" });
  const res = await p.chat({ system: "S", messages: [{ role: "user", content: "x" }], tools: [], maxTokens: 16000, forceTool: "f" });
  assert.deepEqual(res, { content: [{ type: "text", text: "hi" }], stopReason: "end_turn" });
  assert.equal(calls[0].url, `${PRO_API}/chat`);
  assert.equal(calls[0].headers.authorization, "Bearer tok");
  assert.deepEqual({ task: calls[0].body.task, run_id: calls[0].body.run_id, force_tool: calls[0].body.force_tool }, { task: "interview", run_id: "run-1", force_tool: "f" });
  assert.equal(calls[0].body.model, undefined); // the server picks the model

  await assert.rejects(new ProProvider(http, "interview", { getToken: async () => null, runId: "r" }).chat({ system: "S", messages: [], tools: [] }), /Sign in to Pro/);
  await assert.rejects(new ProProvider(http, "interview", { getToken: async () => "t" }).chat({ system: "S", messages: [], tools: [] }), /wasn't started on Pro/);
  // Summaries need no run
  await new ProProvider(http, "summary", { getToken: async () => "t" }).chat({ system: "S", messages: [{ role: "user", content: "x" }], tools: [] });
  assert.equal(calls[1].body.task, "summary");

  const over = fakeHttp({ status: 429, json: { error: { message: "You've used all 10 new game interviews this month." }, usage: { interviews: { used: 10, limit: 10 } } } });
  await assert.rejects(proStartRun(over.http, "t", "interview"), (e: any) => e instanceof ProError && e.status === 429 && /all 10/.test(e.message) && !!e.usage);
  const ok = fakeHttp({ status: 200, json: { run_id: "r9", usage: { interviews: { used: 1, limit: 10 } } } });
  assert.equal((await proStartRun(ok.http, "t", "ai_run")).runId, "r9");
  assert.deepEqual(ok.calls[0].body, { kind: "ai_run" });
  const u = fakeHttp({ status: 200, json: { active: true, interviews: { used: 2, limit: 10 } } });
  assert.equal((await proFetchUsage(u.http, "t")).active, true);
  assert.equal(u.calls[0].method, "GET");
  assert.equal(makeProvider(http, settings({ plan: "pro" }), { mode: "ai", kind: "new", title: "T" }).label, "Pro");
});

test("Pro billing: plan info and Stripe links", async () => {
  const { proFetchUsage, proBillingLink } = await import("../src/ai/providers.ts");
  const u = fakeHttp({ status: 200, json: { active: true, status: "active", plan: "yearly", cancel_at_period_end: true, renews_at: "2027-11-27T00:00:00Z", interviews: { used: 1, limit: 4 } } });
  const { plan } = await proFetchUsage(u.http, "t");
  assert.deepEqual(plan, { active: true, status: "active", plan: "yearly", cancelAtPeriodEnd: true, renewsAt: "2027-11-27T00:00:00Z" });
  const c = fakeHttp({ status: 200, json: { url: "https://checkout.stripe.com/c/x" } });
  assert.equal(await proBillingLink(c.http, "t", { checkout: "yearly" }), "https://checkout.stripe.com/c/x");
  assert.ok(c.calls[0].url.endsWith("/pro/checkout"));
  assert.deepEqual(c.calls[0].body, { plan: "yearly" });
  await proBillingLink(c.http, "t", { portal: true });
  assert.ok(c.calls[1].url.endsWith("/pro/portal"));
  await assert.rejects(proBillingLink(fakeHttp({ status: 409, json: { error: { message: "You're already on Pro." } } }).http, "t", { checkout: "monthly" }), /already on Pro/);
});
