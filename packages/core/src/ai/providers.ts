import { ScriptedProvider, type ScriptedOptions } from "./scripted";
import { OpenAICompatProvider } from "./openai-compat";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "../auth/supabase";
import { ProviderError, type AIProvider, type ChatRequest, type ChatResponse, type ContentBlock, type HttpClient, type Message } from "./types";

export interface ModelOption { id: string; label: string }

export const CLAUDE_MODELS: ModelOption[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
];

// ---------------------------------------------------------------- provider presets

export type ProviderId = "anthropic" | "openai" | "gemini" | "openrouter" | "ollama" | "lmstudio" | "custom";

export interface ProviderPreset {
  id: ProviderId;
  label: string;
  /** Default API base URL. Empty for custom (the user supplies one). */
  baseUrl: string;
  /** Whether the user can change the base URL in the settings */
  editableUrl: boolean;
  keyRequired: boolean;
  keyPlaceholder: string;
  /** Where to get a key (or the app to download) */
  keyUrl?: string;
  keyUrlLabel?: string;
  /** Model used when the user hasn't picked one. Empty means they must pick. */
  defaultModel: string;
  modelPlaceholder: string;
  /** Fixed model list (Claude). Others load their list from the provider's /models endpoint. */
  models?: ModelOption[];
  /** A faster, cheaper model for short jobs (summaries for Extract and Regenerate) */
  fastModel?: ModelOption;
  /** Runs on the user's own computer: desktop only, no key */
  local: boolean;
  /** OpenAI's newer models want max_completion_tokens instead of max_tokens */
  tokensParam?: "max_tokens" | "max_completion_tokens";
  note?: string;
}

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "anthropic", label: "Anthropic (Claude)", baseUrl: "https://api.anthropic.com/v1", editableUrl: false,
    keyRequired: true, keyPlaceholder: "sk-ant-…", keyUrl: "https://console.anthropic.com", keyUrlLabel: "Get a key",
    defaultModel: "claude-sonnet-5-5", modelPlaceholder: "", models: CLAUDE_MODELS, local: false,
    fastModel: { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    note: "Recommended. The interview is built and tested on Claude.",
  },
  {
    id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", editableUrl: false,
    keyRequired: true, keyPlaceholder: "sk-…", keyUrl: "https://platform.openai.com/api-keys", keyUrlLabel: "Get a key",
    defaultModel: "", modelPlaceholder: "Load models, or type a model ID", local: false, tokensParam: "max_completion_tokens",
  },
  {
    id: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", editableUrl: false,
    keyRequired: true, keyPlaceholder: "AIza…", keyUrl: "https://aistudio.google.com/apikey", keyUrlLabel: "Get a key",
    defaultModel: "gemini-flash-latest", modelPlaceholder: "gemini-flash-latest", local: false,
  },
  {
    id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", editableUrl: false,
    keyRequired: true, keyPlaceholder: "sk-or-…", keyUrl: "https://openrouter.ai/keys", keyUrlLabel: "Get a key",
    defaultModel: "", modelPlaceholder: "Load models, or type a model ID", local: false,
    note: "One key for models from many companies.",
  },
  {
    id: "ollama", label: "Ollama (on this computer)", baseUrl: "http://localhost:11434/v1", editableUrl: true,
    keyRequired: false, keyPlaceholder: "", keyUrl: "https://ollama.com/download", keyUrlLabel: "Download Ollama",
    defaultModel: "", modelPlaceholder: "Load models, or type a model name", local: true,
    note: "Free and offline. Desktop only. Small models may skip questions or write messier docs.",
  },
  {
    id: "lmstudio", label: "LM Studio (on this computer)", baseUrl: "http://localhost:1234/v1", editableUrl: true,
    keyRequired: false, keyPlaceholder: "", keyUrl: "https://lmstudio.ai", keyUrlLabel: "Download LM Studio",
    defaultModel: "", modelPlaceholder: "Load models, or type a model name", local: true,
    note: "Free and offline. Desktop only. Start the local server in LM Studio first.",
  },
  {
    id: "custom", label: "Other (OpenAI-compatible)", baseUrl: "", editableUrl: true,
    keyRequired: false, keyPlaceholder: "Optional", defaultModel: "", modelPlaceholder: "Model ID", local: false,
    note: "Any service with an OpenAI-compatible chat completions API that supports tool calling.",
  },
];

export function providerPreset(id: string | undefined): ProviderPreset {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

// ---------------------------------------------------------------- settings

export interface ProviderSettings {
  plan: "free" | "pro";
  /** Free tier: the static interview (no key) or the full AI interview with the user's own key */
  freeMode: "static" | "ai";
  provider: ProviderId;
  /** One key per provider, so switching back and forth keeps them */
  apiKeys: Partial<Record<ProviderId, string>>;
  models: Partial<Record<ProviderId, string>>;
  /** Overrides for providers with an editable URL (local servers, custom) */
  baseUrls: Partial<Record<ProviderId, string>>;
  /** Use the provider's fast model (Claude Haiku) for summaries. The interview always uses the chosen model. */
  fastSummaries: boolean;
}

/** What a provider is being used for: the interview (and GDD writing), or short summaries. */
export type ProviderTask = "interview" | "summary";

export function providerKey(s: ProviderSettings): string { return (s.apiKeys?.[s.provider] ?? "").trim(); }
export function providerModel(s: ProviderSettings): string {
  return (s.models?.[s.provider] ?? "").trim() || providerPreset(s.provider).defaultModel;
}
export function providerBaseUrl(s: ProviderSettings): string {
  const p = providerPreset(s.provider);
  const custom = p.editableUrl ? (s.baseUrls?.[s.provider] ?? "").trim() : "";
  return (custom || p.baseUrl).replace(/\/+$/, "");
}

/** The model for a task: the fast model for summaries when that's turned on, otherwise the chosen model. */
export function modelFor(s: ProviderSettings, task: ProviderTask = "interview"): string {
  const fast = providerPreset(s.provider).fastModel;
  if (task === "summary" && fast && s.fastSummaries !== false) return fast.id;
  return providerModel(s);
}

/** Which interview a new session gets. */
export function interviewMode(s: Pick<ProviderSettings, "plan" | "freeMode">): "static" | "ai" {
  return s.plan === "free" && s.freeMode === "static" ? "static" : "ai";
}

/**
 * Why the full AI interview can't run with these settings, or null when it can.
 * Only meaningful in AI mode on the Free plan.
 */
export function providerProblem(s: ProviderSettings): string | null {
  const p = providerPreset(s.provider);
  if (!providerBaseUrl(s)) return `Add the API address for ${p.label} in the settings.`;
  if (p.keyRequired && !providerKey(s)) return `Add your ${p.label} API key in the settings to use the full AI interview, or switch back to the static interview.`;
  if (!providerModel(s)) return `Pick a model for ${p.label} in the settings.`;
  return null;
}

// ---------------------------------------------------------------- providers

/** Free plan with Claude: the user's own Anthropic key, straight to the Messages API. */
export class AnthropicProvider implements AIProvider {
  readonly label = "Claude (your key)";
  constructor(private http: HttpClient, private apiKey: string, private model: string) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    if (!this.apiKey) throw new ProviderError("Add your Claude API key in the plugin settings.");
    let res;
    try {
      res = await this.http.postJson(
        "https://api.anthropic.com/v1/messages",
        { "content-type": "application/json", "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
        {
          model: this.model,
          max_tokens: req.maxTokens ?? 8000,
          // The skill text is long and identical on every call, so it is cached.
          system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
          tools: req.tools,
          ...(req.forceTool ? { tool_choice: { type: "tool", name: req.forceTool } } : {}),
          messages: withHistoryCache(req.messages),
        },
      );
    } catch (e) {
      throw new ProviderError(`Couldn't reach Claude. Check your internet connection. (${(e as Error).message})`);
    }
    if (res.status === 401) throw new ProviderError("Your Claude API key was rejected. Check it in the plugin settings.");
    const reply = res.json as ModelReply | undefined;
    if (res.status >= 400) throw new ProviderError(`Claude API error ${res.status}${errorText(reply) ? `: ${errorText(reply)}` : ""}`);
    return { content: reply?.content ?? [], stopReason: reply?.stop_reason ?? "end_turn" };
  }
}

/**
 * Mark the end of the conversation as a cache breakpoint. The next turn then reads everything
 * up to here from the cache (5-10% of the input price) instead of paying for it again.
 * The system prompt has its own breakpoint; one-message requests (summaries, the first turn)
 * skip this, since a cache write costs more than a plain read and nothing would reuse it.
 */
export function withHistoryCache(messages: Message[]): unknown[] {
  if (messages.length < 2) return messages;
  const last = messages[messages.length - 1];
  const blocks: (ContentBlock & { cache_control?: unknown })[] =
    typeof last.content === "string" ? (last.content ? [{ type: "text", text: last.content }] : []) : last.content.map((b) => ({ ...b }));
  if (!blocks.length) return messages;
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: "ephemeral" } };
  return [...messages.slice(0, -1), { ...last, content: blocks }];
}

/** The Pro server (a Supabase Edge Function) */
export const PRO_API = `${SUPABASE_URL}/functions/v1/pro`;

/** How a Pro provider gets the signed-in user's token, and which counted run it belongs to. */
export interface ProAccess {
  getToken: () => Promise<string | null>;
  /** The run the server counted when this interview / Deepen / Update started. Summaries have none. */
  runId?: string;
}

const proHeaders = (token: string) => ({ "content-type": "application/json", authorization: `Bearer ${token}`, apikey: SUPABASE_PUBLISHABLE_KEY });

/** An error reply from Claude, the Pro server or Supabase. Any field can be missing. */
interface ErrorReply { error?: string | { message?: string }; message?: string; msg?: string }
/** A model's reply in Claude's shape (Claude itself and the Pro server). */
interface ModelReply extends ErrorReply { content?: ContentBlock[]; stop_reason?: ChatResponse["stopReason"] }

function errorText(j: ErrorReply | undefined): string | undefined {
  const e = j?.error;
  return typeof e === "string" ? e : e?.message;
}

function proErrorMessage(status: number, json: unknown): string {
  const j = json as ErrorReply | undefined;
  const msg = errorText(j);
  if (typeof msg === "string" && msg) return msg;
  // Errors from Supabase itself (before our function runs) use { message } or { msg }
  const outer = j?.message ?? j?.msg;
  if (status === 404) return `The Pro server wasn't found. Deploy it with "supabase functions deploy pro --no-verify-jwt".${outer ? ` (${outer})` : ""}`;
  if (typeof outer === "string" && outer) return `${outer} (error ${status})`;
  if (status === 401) return "Your sign-in has expired. Sign in again in the plugin's settings.";
  return `The Pro server had a problem (error ${status}). Try again.`;
}

async function proCall(http: HttpClient, method: "GET" | "POST", path: string, token: string, body?: unknown) {
  try {
    if (method === "GET") {
      if (!http.getJson) throw new Error("GET isn't supported here");
      return await http.getJson(`${PRO_API}/${path}`, proHeaders(token));
    }
    return await http.postJson(`${PRO_API}/${path}`, proHeaders(token), body ?? {});
  } catch (e) {
    throw new ProviderError(`Couldn't reach the Pro server. Check your internet connection. (${(e as Error).message})`);
  }
}

/** A Pro error that may carry fresh usage numbers (e.g. when a limit is reached). */
export class ProError extends ProviderError {
  constructor(message: string, readonly status: number, readonly usage?: unknown) { super(message); }
}

/** Counts a new interview ("interview") or Deepen / Update idea ("ai_run") on the server. */
export async function proStartRun(http: HttpClient, token: string, kind: "interview" | "ai_run"): Promise<{ runId: string; usage: unknown }> {
  const res = await proCall(http, "POST", "start", token, { kind });
  const j = res.json as { run_id?: string; usage?: unknown } | undefined;
  if (res.status >= 400 || !j?.run_id) throw new ProError(proErrorMessage(res.status, res.json), res.status, j?.usage);
  return { runId: j.run_id, usage: j.usage };
}

/** The account's Pro subscription, as the server reports it */
export interface ProPlanInfo {
  active: boolean;
  /** none, active, trialing, past_due, canceled or inactive */
  status: string;
  plan: "monthly" | "yearly" | null;
  cancelAtPeriodEnd: boolean;
  /** ISO 8601, when the current billing period ends */
  renewsAt: string | null;
}

/** This month's usage from the server (in the shape parseProUsage reads) and the subscription. */
export async function proFetchUsage(http: HttpClient, token: string): Promise<{ active: boolean; usage: unknown; plan: ProPlanInfo }> {
  const res = await proCall(http, "GET", "usage", token);
  if (res.status >= 400) throw new ProError(proErrorMessage(res.status, res.json), res.status);
  const j = (res.json ?? {}) as { active?: boolean; status?: unknown; plan?: unknown; cancel_at_period_end?: boolean; renews_at?: unknown };
  const plan: ProPlanInfo = {
    active: !!j.active,
    status: typeof j.status === "string" ? j.status : "none",
    plan: j.plan === "monthly" || j.plan === "yearly" ? j.plan : null,
    cancelAtPeriodEnd: !!j.cancel_at_period_end,
    renewsAt: typeof j.renews_at === "string" ? j.renews_at : null,
  };
  return { active: plan.active, usage: j, plan };
}

/** A Stripe link: the payment page for a plan, or the page to manage the subscription. */
export async function proBillingLink(http: HttpClient, token: string, what: { checkout: "monthly" | "yearly" } | { portal: true }): Promise<string> {
  const res = "checkout" in what
    ? await proCall(http, "POST", "checkout", token, { plan: what.checkout })
    : await proCall(http, "POST", "portal", token, {});
  const url = (res.json as { url?: unknown } | undefined)?.url;
  if (res.status >= 400 || typeof url !== "string") throw new ProError(proErrorMessage(res.status, res.json), res.status);
  return url;
}

/**
 * Pro plan: requests go to our server, which picks the model (Sonnet for interviews,
 * Haiku for summaries), caches the prompt and history, and checks the user's run.
 */
export class ProProvider implements AIProvider {
  readonly label = "Pro";
  constructor(private http: HttpClient, readonly task: ProviderTask, private access?: ProAccess) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const token = await this.access?.getToken();
    if (!token) throw new ProviderError("Sign in to Pro in the plugin's settings.");
    if (this.task === "interview" && !this.access?.runId) throw new ProviderError("This interview wasn't started on Pro. Start it again.");
    const res = await proCall(this.http, "POST", "chat", token, {
      task: this.task,
      run_id: this.access?.runId,
      system: req.system,
      messages: req.messages,
      tools: req.tools,
      force_tool: req.forceTool,
      max_tokens: req.maxTokens,
    });
    if (res.status >= 400) throw new ProError(proErrorMessage(res.status, res.json), res.status);
    const reply = res.json as ModelReply | undefined;
    return { content: reply?.content ?? [], stopReason: reply?.stop_reason ?? "end_turn" };
  }
}

/**
 * The provider for a session. Static sessions always stay static (even after a key is added),
 * so a resumed interview keeps asking the same questions.
 */
export function makeProvider(
  http: HttpClient,
  s: ProviderSettings,
  session: { mode: "static" | "ai"; task?: ProviderTask; pro?: ProAccess } & ScriptedOptions,
): AIProvider {
  if (session.mode === "static") return new ScriptedProvider(session);
  const task = session.task ?? "interview";
  if (s.plan === "pro") return new ProProvider(http, task, session.pro);
  if (!s.provider || s.provider === "anthropic") return new AnthropicProvider(http, providerKey(s), modelFor(s, task));
  const p = providerPreset(s.provider);
  return new OpenAICompatProvider(http, {
    label: p.label,
    baseUrl: providerBaseUrl(s),
    apiKey: providerKey(s),
    model: modelFor(s, task),
    local: p.local,
    tokensParam: p.tokensParam ?? "max_tokens",
    extraHeaders: p.id === "openrouter" ? { "X-Title": "I Have a Game Idea" } : undefined,
  });
}

/**
 * The models a provider offers, from its /models endpoint (OpenAI-compatible providers),
 * or the fixed list for Claude. Throws ProviderError with a readable message.
 */
export async function listModels(http: HttpClient, s: ProviderSettings): Promise<ModelOption[]> {
  const p = providerPreset(s.provider);
  if (p.models) return p.models;
  if (!http.getJson) throw new ProviderError("Loading models isn't supported here. Type the model ID instead.");
  const base = providerBaseUrl(s);
  if (!base) throw new ProviderError("Add the API address first.");
  const key = providerKey(s);
  if (p.keyRequired && !key) throw new ProviderError(`Add your ${p.label} API key first.`);
  let res;
  try {
    res = await http.getJson(`${base}/models`, key ? { authorization: `Bearer ${key}` } : {});
  } catch (e) {
    throw new ProviderError(p.local ? `Couldn't reach ${p.label} at ${base}. Is it running?` : `Couldn't reach ${p.label}. (${(e as Error).message})`);
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError(`Your ${p.label} API key was rejected.`);
  const list = res.json as (ErrorReply & { data?: { id?: string; name?: string }[]; models?: { id?: string; name?: string }[] }) | undefined;
  if (res.status >= 400) throw new ProviderError(`${p.label} error ${res.status}${errorText(list) ? `: ${errorText(list)}` : ""}`);
  const data = Array.isArray(list?.data) ? list.data : Array.isArray(list?.models) ? list.models : [];
  const models = data
    .map((m) => {
      // Gemini's compatible endpoint returns "models/gemini-..." ids
      const id = String(m.id ?? m.name ?? "").replace(/^models\//, "");
      const name = typeof m.name === "string" && m.name !== m.id && !m.name.startsWith("models/") ? m.name : "";
      return { id, label: name ? `${name} (${id})` : id };
    })
    .filter((m) => m.id);
  models.sort((a, b) => a.id.localeCompare(b.id));
  if (!models.length) throw new ProviderError(p.local ? `${p.label} has no models yet. Download one in ${p.label} first.` : `${p.label} returned no models.`);
  return models;
}
