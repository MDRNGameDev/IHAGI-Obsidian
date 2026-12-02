import type { SummaryRequest, SummaryResult } from "../doc/extract";
import { summaryPrompt } from "./prompt";
import { isStatic, staticSummaries } from "./scripted";
import { SUMMARY_TOOL } from "./tools";
import { ProviderError, type AIProvider, type ToolUseBlock } from "./types";

/** One AI call that writes summaries for extracted docs. */
export async function summarizeWithAI(provider: AIProvider, platform: string, reqs: SummaryRequest[]): Promise<SummaryResult[]> {
  if (!reqs.length) return [];
  if (isStatic(provider)) return staticSummaries(reqs);
  const docs = reqs
    .map((r) => `<doc id="${r.id}" title="${r.title.replace(/"/g, "'")}" type="${r.type}">\n${r.content}\n</doc>`)
    .join("\n\n");
  const res = await provider.chat({
    system: summaryPrompt(platform),
    messages: [{ role: "user", content: `Summarize each doc:\n\n${docs}` }],
    tools: [SUMMARY_TOOL],
    forceTool: SUMMARY_TOOL.name,
    maxTokens: 4000,
  });
  const use = res.content.find((b): b is ToolUseBlock => b.type === "tool_use" && b.name === SUMMARY_TOOL.name);
  if (!use) throw new ProviderError("The AI didn't return summaries. Try again.");
  const byId = new Map<string, SummaryResult>();
  const list = (use.input?.summaries ?? []) as { id?: unknown; summary?: unknown; type?: string; name?: string; aliases?: unknown; link_names?: unknown }[];
  for (const s of list) {
    byId.set(String(s.id), {
      id: String(s.id),
      summary: typeof s.summary === "string" ? s.summary.trim() : "",
      type: s.type,
      name: s.name,
      aliases: Array.isArray(s.aliases) ? (s.aliases as unknown[]).map(String) : undefined,
      linkNames: Array.isArray(s.link_names) ? (s.link_names as unknown[]).map(String) : undefined,
    });
  }
  const missing = reqs.filter((r) => !byId.get(r.id)?.summary);
  if (missing.length) throw new ProviderError(`No summary came back for ${missing.map((m) => m.title).join(", ")}. Try again.`);
  return reqs.map((r) => byId.get(r.id)!);
}
