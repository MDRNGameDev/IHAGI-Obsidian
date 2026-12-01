// The Pro server's rules, with no Supabase or Deno code so they can be tested anywhere.
// index.ts wires these to HTTP, the database and Anthropic.

export type Task = "interview" | "summary";
export type RunKind = "interview" | "ai_run";

/** Server-side model choice. The plugin never picks the model on Pro. */
export const MODELS: Record<Task, string> = {
  interview: "claude-sonnet-5-5",
  summary: "claude-haiku-5-5",
};

/** The most output tokens one request may ask for */
export const MAX_TOKENS: Record<Task, number> = { interview: 16000, summary: 4000 };

/** Request size guard: the instructions are ~45 KB and a long interview with docs stays well under this. */
export const MAX_BODY_BYTES = 1_500_000;

export interface Limits { interviews: number; aiRuns: number }

/** Limits come from environment variables so they can be raised without a deploy. */
export function limitsFrom(env: (k: string) => string | undefined): Limits {
  const n = (k: string, d: number) => {
    const v = Number(env(k));
    return Number.isInteger(v) && v >= 0 ? v : d;
  };
  return { interviews: n("PRO_INTERVIEWS_PER_MONTH", 4), aiRuns: n("PRO_AI_RUNS_PER_MONTH", 20) };
}

// ---------------------------------------------------------------- subscriptions and periods

export interface Subscription {
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
}

export function isActive(sub: Subscription | null): boolean {
  return !!sub && (sub.status === "active" || sub.status === "trialing");
}

function addMonths(d: Date, n: number): Date {
  const r = new Date(d.getTime());
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  // Clamp to the month's last day (Jan 31 + 1 month = Feb 28/29)
  const last = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
  r.setUTCDate(Math.min(day, last));
  return r;
}

/** Longest billing period treated as one usage month (Stripe's monthly periods are 28-31 days) */
const MONTH_MS = 32 * 86_400_000;

/**
 * The usage window that contains `now`. Limits are always monthly, whatever the plan:
 * - a monthly plan's current Stripe billing period is used as is;
 * - a yearly plan (or a stale period) is split into monthly windows from its start date,
 *   so a yearly subscriber resets every month too, on the same day of the month;
 * - with no dates at all (a hand-made test subscription), the calendar month.
 */
export function periodFor(sub: Subscription | null, now: Date = new Date()): { start: Date; end: Date } {
  const start = sub?.current_period_start ? new Date(sub.current_period_start) : null;
  const end = sub?.current_period_end ? new Date(sub.current_period_end) : null;
  if (start && end && start <= now && now < end && end.getTime() - start.getTime() <= MONTH_MS) return { start, end };
  if (start && !Number.isNaN(start.getTime()) && start <= now) {
    let s = start;
    let i = 0;
    while (addMonths(start, i + 1) <= now) i++;
    s = addMonths(start, i);
    return { start: s, end: addMonths(start, i + 1) };
  }
  const s = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start: s, end: addMonths(s, 1) };
}

/** The usage reply the plugin reads (parseProUsage in the plugin). */
export function usageJson(limits: Limits, used: { interviews: number; aiRuns: number }, period: { end: Date }) {
  return {
    interviews: { used: used.interviews, limit: limits.interviews },
    ai_runs: { used: used.aiRuns, limit: limits.aiRuns },
    resets_at: period.end.toISOString(),
  };
}

export function limitMessage(kind: RunKind, limit: number, end: Date, now: Date = new Date()): string {
  const days = Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86_400_000));
  const when = days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  const what = kind === "interview" ? `all ${limit} new game interviews` : `all ${limit} Deepen and Update idea runs`;
  return `You've used ${what} this month. They reset ${when}. Extract and Regenerate still work.`;
}

// ---------------------------------------------------------------- requests

export class BadRequest extends Error {}

export interface StartRequest { kind: RunKind }

export function parseStart(body: any): StartRequest {
  const k = body?.kind;
  if (k === "interview" || k === "ai_run") return { kind: k };
  throw new BadRequest('kind must be "interview" or "ai_run"');
}

export interface ChatRequest {
  task: Task;
  runId: string | null;
  system: string;
  messages: unknown[];
  tools: unknown[];
  forceTool?: string;
  maxTokens: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseChat(body: any): ChatRequest {
  const task: Task = body?.task === "summary" ? "summary" : "interview";
  if (typeof body?.system !== "string" || !body.system) throw new BadRequest("system is required");
  if (!Array.isArray(body?.messages) || !body.messages.length) throw new BadRequest("messages are required");
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  const runId = typeof body?.run_id === "string" && UUID.test(body.run_id) ? body.run_id : null;
  // Interviews, Deepen and Update idea must belong to a run that was started (and counted).
  if (task === "interview" && !runId) throw new BadRequest("run_id is required for interviews");
  const asked = Number(body?.max_tokens);
  const maxTokens = Math.min(Number.isFinite(asked) && asked > 0 ? Math.floor(asked) : MAX_TOKENS[task], MAX_TOKENS[task]);
  const forceTool = typeof body?.force_tool === "string" && body.force_tool ? body.force_tool : undefined;
  return { task, runId, system: body.system, messages: body.messages, tools, forceTool, maxTokens };
}

/** Same as the plugin: cache the conversation so far, so each turn pays a fraction for the history. */
export function withHistoryCache(messages: any[]): any[] {
  if (messages.length < 2) return messages;
  const last = messages[messages.length - 1];
  const blocks = typeof last.content === "string"
    ? (last.content ? [{ type: "text", text: last.content }] : [])
    : Array.isArray(last.content) ? last.content.map((b: any) => ({ ...b })) : [];
  if (!blocks.length) return messages;
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: "ephemeral" } };
  return [...messages.slice(0, -1), { ...last, content: blocks }];
}

/** The Anthropic Messages API body for a Pro request. */
export function anthropicBody(req: ChatRequest) {
  return {
    model: MODELS[req.task],
    max_tokens: req.maxTokens,
    system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
    ...(req.tools.length ? { tools: req.tools } : {}),
    ...(req.forceTool ? { tool_choice: { type: "tool", name: req.forceTool } } : {}),
    messages: withHistoryCache(req.messages),
  };
}

/** Turn an Anthropic error into one the plugin can show. Never includes request content. */
export function anthropicError(status: number, json: any): { status: number; message: string } {
  if (status === 429 || status === 529) return { status: 503, message: "Claude is busy right now. Wait a moment and press Retry." };
  if (status >= 500) return { status: 502, message: "Claude had a problem. Press Retry." };
  const detail = typeof json?.error?.message === "string" ? json.error.message : "";
  return { status: 502, message: `Claude couldn't handle this request${detail ? `: ${detail}` : ""}.` };
}
