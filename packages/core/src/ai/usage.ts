// Pro plan usage: what each month includes, how much is used, and whether a new run fits.
// The Pro server is the source of truth; the plugin shows its numbers and checks them
// before starting something, so users see a clear message instead of a failed request.

/** What a Pro month includes. Extract and Regenerate are unlimited. */
export const PRO_LIMITS = { interviews: 4, aiRuns: 20 } as const;

export interface UsageMeter { used: number; limit: number }

export interface ProUsage {
  /** New game interviews. One counts when it starts; resuming is free. */
  interviews: UsageMeter;
  /** Deepen and Update idea runs, combined */
  aiRuns: UsageMeter;
  /** When the meters go back to zero (the billing date), ISO 8601 */
  resetsAt: string | null;
  /** When these numbers were fetched, ISO 8601 */
  checkedAt: string;
}

/** What a run counts against. Extract, Regenerate and resuming count against nothing. */
export type UsageKind = "interview" | "aiRun" | "free";

/** The Pro server's usage reply → ProUsage. Missing or bad numbers fall back to the plan's limits and zero use. */
export function parseProUsage(reply: unknown, now: Date = new Date()): ProUsage {
  const json = reply as { resets_at?: unknown; interviews?: unknown; ai_runs?: unknown } | null | undefined;
  const meter = (raw: unknown, fallback: number): UsageMeter => {
    const m = raw as { limit?: unknown; used?: unknown } | null | undefined;
    const limit = Number.isFinite(Number(m?.limit)) && Number(m?.limit) >= 0 ? Math.floor(Number(m?.limit)) : fallback;
    const used = Number.isFinite(Number(m?.used)) ? Math.max(0, Math.floor(Number(m?.used))) : 0;
    return { used, limit };
  };
  const reset = typeof json?.resets_at === "string" && !Number.isNaN(Date.parse(json.resets_at)) ? json.resets_at : null;
  return {
    interviews: meter(json?.interviews, PRO_LIMITS.interviews),
    aiRuns: meter(json?.ai_runs, PRO_LIMITS.aiRuns),
    resetsAt: reset,
    checkedAt: now.toISOString(),
  };
}

/** A fresh month: nothing used yet. Shown before the first fetch. */
export function emptyProUsage(now: Date = new Date()): ProUsage {
  return {
    interviews: { used: 0, limit: PRO_LIMITS.interviews },
    aiRuns: { used: 0, limit: PRO_LIMITS.aiRuns },
    resetsAt: null,
    checkedAt: now.toISOString(),
  };
}

export function remaining(m: UsageMeter): number { return Math.max(0, m.limit - m.used); }

/** 0 to 1, for a progress bar */
export function fraction(m: UsageMeter): number { return m.limit > 0 ? Math.min(1, m.used / m.limit) : 1; }

/** "Resets in 12 days" / "Resets tomorrow" / "Resets today", or "" when unknown */
export function resetLabel(resetsAt: string | null, now: Date = new Date()): string {
  if (!resetsAt) return "";
  const ms = Date.parse(resetsAt) - now.getTime();
  if (Number.isNaN(ms)) return "";
  const days = Math.ceil(ms / 86_400_000);
  if (days <= 0) return "Resets today";
  if (days === 1) return "Resets tomorrow";
  return `Resets in ${days} days`;
}

/** Why this run can't start on the current usage, or null when it can. */
export function limitProblem(usage: ProUsage, kind: UsageKind, now: Date = new Date()): string | null {
  if (kind === "free") return null;
  const m = kind === "interview" ? usage.interviews : usage.aiRuns;
  if (remaining(m) > 0) return null;
  const what = kind === "interview" ? `all ${m.limit} new game interviews` : `all ${m.limit} Deepen and Update idea runs`;
  const reset = resetLabel(usage.resetsAt, now);
  return `You've used ${what} this month.${reset ? ` ${reset.replace("Resets", "They reset")}.` : ""} Extract and Regenerate still work, and you can switch to Free with your own key at any time.`;
}
