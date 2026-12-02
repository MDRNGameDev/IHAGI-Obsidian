// The static interview (Free tier, no API key). It implements AIProvider, so the Session engine
// and every panel screen work unchanged: instead of a model choosing questions, it walks the
// question bank in order and assembles GDD.md from a template.
//
// It keeps no state of its own. Each turn is worked out from the conversation so far, so a saved
// session resumes exactly where it stopped.

import bank from "../spec/questions-v2.json";
import { SPEC } from "../spec";
import type { SummaryRequest, SummaryResult } from "../doc/extract";
import type { AIProvider, ChatRequest, ChatResponse, ContentBlock, Message, ToolUseBlock } from "./types";

export interface StaticQuestion {
  id: string;
  label: string;
  question: string;
  options?: string[];
  multiline?: boolean;
  format?: "quote";
}

export const QUESTIONS = bank as { id: string; subsections: Record<string, StaticQuestion[]> };

interface Asked { sub: string; q: StaticQuestion }

/** Every question in interview order, with the subsection it belongs to. */
export function questionOrder(): Asked[] {
  const out: Asked[] = [];
  for (const s of SPEC.sections) for (const sub of s.subsections) for (const q of QUESTIONS.subsections[sub.id] ?? []) out.push({ sub: sub.id, q });
  return out;
}

export interface ScriptedOptions {
  kind: "new" | "deepen";
  /** Deepen: the doc and its type */
  target?: string;
  docType?: string;
  /** Game title for the GDD heading */
  title: string;
}

const SPECIAL = new Set(["SKIPPED", "YOU_DECIDE", "PROCEED"]);

/** Tool calls made so far and the answer each got. */
function history(messages: Message[]): { use: ToolUseBlock; result?: string }[] {
  const results = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== "user" || typeof m.content === "string") continue;
    for (const b of m.content) if (b.type === "tool_result") results.set(b.tool_use_id, b.content);
  }
  const out: { use: ToolUseBlock; result?: string }[] = [];
  for (const m of messages) {
    if (m.role !== "assistant" || typeof m.content === "string") continue;
    for (const b of m.content) if (b.type === "tool_use") out.push({ use: b, result: results.get(b.id) });
  }
  return out;
}

function sectionOf(subId: string) {
  return SPEC.sections.find((s) => s.subsections.some((x) => x.id === subId))!;
}

export class ScriptedProvider implements AIProvider {
  readonly label = "Static interview";
  readonly isStatic = true;
  constructor(private o: ScriptedOptions) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const turn = req.messages.length;
    const id = (n: number) => `static_${turn}_${n}`;
    const blocks = this.o.kind === "deepen" ? this.deepenTurn(req.messages, id) : this.newGameTurn(req.messages, id);
    return { content: blocks, stopReason: "tool_use" };
  }

  // ---------------------------------------------------------------- new game

  private newGameTurn(messages: Message[], id: (n: number) => string): ContentBlock[] {
    const h = history(messages);
    const asked = h.filter((x) => x.use.name === "ask_question");
    const all = questionOrder();
    const proceeded = asked.some((x) => x.result === "PROCEED");
    const review = h.filter((x) => x.use.name === "review_gdd").pop();

    if (review?.result?.startsWith("SAVED")) {
      return [{ type: "tool_use", id: id(0), name: "finish", input: { summary: `**${this.o.title}'s GDD is saved.**\n\nExtract any section into its own doc to keep building it out. Add your own AI API key in the settings any time for the full AI interview.` } }];
    }

    if (!proceeded && asked.length < all.length) {
      const next = all[asked.length];
      const sec = sectionOf(next.sub);
      const inSection = all.filter((a) => sectionOf(a.sub).id === sec.id);
      const nInSection = inSection.findIndex((a) => a.q.id === next.q.id && a.sub === next.sub) + 1;
      const secIdx = SPEC.sections.indexOf(sec);
      const sub = sec.subsections.find((x) => x.id === next.sub)!;
      return [
        {
          type: "tool_use", id: id(0), name: "update_tracker",
          input: {
            done: SPEC.sections.slice(0, secIdx).map((s) => `${s.id} ${s.title}`),
            current: `${sec.id} ${sec.title}`,
            pending: SPEC.sections.slice(secIdx + 1).map((s) => `${s.id} ${s.title}`),
            detail: `Question ${nInSection} of ${inSection.length}`,
          },
        },
        {
          type: "tool_use", id: id(1), name: "ask_question",
          input: {
            doc: `${sub.id} ${sub.title}`, topic: next.q.label, question: next.q.question,
            options: (next.q.options ?? []).map((label) => ({ label })), allow_other: true,
            multiline: !!next.q.multiline, qid: `${next.sub}/${next.q.id}`,
          },
        },
      ];
    }

    // Every question answered (or the developer chose Proceed): write the GDD and show it.
    const answers = new Map<string, string>();
    for (const a of asked) answers.set(String(a.use.input?.qid), a.result ?? "SKIPPED");
    const parts = buildStaticGdd(this.o.title, answers);
    const out: ContentBlock[] = Object.entries(parts).map(([part, content], n) => ({ type: "tool_use", id: id(n), name: "write_gdd_part", input: { part, content } }));
    const skipped = [...answers.entries()].filter(([, v]) => SPECIAL.has(v)).length + (all.length - asked.length);
    out.push({
      type: "tool_use", id: id(out.length), name: "review_gdd",
      input: {
        checks: [`${all.length - skipped} of ${all.length} questions answered`, "Failure state asked directly (2.3)", "Saving asked directly (2.3)"],
        skipped: skipped ? [`${skipped} question${skipped === 1 ? "" : "s"}, listed at the end of the GDD`] : [],
        picks: [],
      },
    });
    return out;
  }

  // ---------------------------------------------------------------- deepen

  private deepenTurn(messages: Message[], id: (n: number) => string): ContentBlock[] {
    const h = history(messages);
    const target = this.o.target ?? "";
    const read = h.find((x) => x.use.name === "read_doc");
    if (!read) return [{ type: "tool_use", id: id(0), name: "read_doc", input: { path: target } }];
    const proposal = h.find((x) => x.use.name === "propose_changes");
    if (proposal?.result !== undefined) {
      return [{ type: "tool_use", id: id(0), name: "finish", input: { summary: "**Done.** Run Regenerate GDD to refresh this doc's summary in its parent." } }];
    }

    const doc = read.result ?? "";
    const existing = new Set([...doc.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) => m[1].toLowerCase()));
    const fields = (SPEC.deepen[this.o.docType ?? "doc"] ?? SPEC.deepen.doc)
      .map((f) => {
        const m = f.match(/^([^(]+?)\s*(?:\((.*)\))?$/);
        return { name: (m?.[1] ?? f).trim(), hint: m?.[2] };
      })
      .filter((f) => !existing.has(f.name.toLowerCase()) && f.name.toLowerCase() !== "name");
    const asked = h.filter((x) => x.use.name === "ask_question");
    const proceeded = asked.some((x) => x.result === "PROCEED");

    if (!proceeded && asked.length < fields.length) {
      const f = fields[asked.length];
      return [
        { type: "tool_use", id: id(0), name: "update_tracker", input: { done: [], current: `Deepen · ${target}`, pending: [], detail: `Question ${asked.length + 1} of ${fields.length}` } },
        {
          type: "tool_use", id: id(1), name: "ask_question",
          input: { doc: target, topic: f.name, question: f.hint ? `${f.name}: ${f.hint}?` : `Tell me more: ${f.name}.`, options: [], allow_other: true, multiline: true, qid: f.name },
        },
      ];
    }
    if (!fields.length) {
      return [{ type: "tool_use", id: id(0), name: "finish", input: { summary: "This doc already has every section a Deepen interview covers. Edit it directly to add more." } }];
    }
    const added = asked
      .filter((a) => a.result && !SPECIAL.has(a.result))
      .map((a) => `## ${String(a.use.input.qid)}\n${a.result!.trim()}`);
    if (!added.length) {
      return [{ type: "tool_use", id: id(0), name: "finish", input: { summary: "Nothing to add: every question was skipped." } }];
    }
    const content = `${doc.replace(/\s*$/, "")}\n\n${added.join("\n\n")}\n`;
    return [{ type: "tool_use", id: id(0), name: "propose_changes", input: { changes: [{ path: target, summary: `${added.length} section${added.length === 1 ? "" : "s"} added`, content }] } }];
  }
}

/** True for the static provider (used to pick excerpt summaries and to hide AI-only buttons). */
export function isStatic(p: AIProvider): boolean {
  return (p as { isStatic?: boolean }).isStatic === true;
}

// ---------------------------------------------------------------- the GDD template

function formatAnswer(q: StaticQuestion, answer: string): string {
  const a = answer.trim();
  if (q.format === "quote") return `> **${a.replace(/\n+/g, " ")}**`;
  if (q.multiline || a.includes("\n")) return `**${q.label}:**\n\n${a}`;
  return `**${q.label}:** ${a}`;
}

/** GDD.md parts ("header", "1"…"6", "footer") from the answers, keyed "subsectionId/questionId". */
export function buildStaticGdd(title: string, answers: Map<string, string>): Record<string, string> {
  const parts: Record<string, string> = {
    header: `# ${title} - Game Design Document\n[O] question you skipped`,
  };
  const skippedBySection: string[] = [];
  for (const s of SPEC.sections) {
    const lines: string[] = [`## ${s.id}. ${s.title}`];
    const skipped: string[] = [];
    for (const sub of s.subsections) {
      lines.push(`### ${sub.id} ${sub.title}`);
      for (const q of QUESTIONS.subsections[sub.id] ?? []) {
        const a = answers.get(`${sub.id}/${q.id}`);
        if (a === undefined || SPECIAL.has(a) || !a.trim()) {
          lines.push(`**${q.label}:** [O] ${q.question}`);
          skipped.push(`${sub.id} ${q.label}`);
        } else lines.push(formatAnswer(q, a));
      }
    }
    parts[s.id] = lines.join("\n\n");
    if (skipped.length) skippedBySection.push(`${s.id} ${s.title}: ${skipped.join(", ")}`);
  }
  parts.footer = `---\n**Skipped:** ${skippedBySection.length ? "\n" + skippedBySection.map((x) => `- ${x}`).join("\n") : "none"}`;
  return parts;
}

// ---------------------------------------------------------------- excerpt summaries

function excerpt(md: string, max = 280): string {
  const body = md.replace(/^---[\s\S]*?\n---\s*\n/, "").replace(/<!--[\s\S]*?-->/g, "");
  const text = body
    .split("\n")
    .filter((l) => !/^\s*(#|\||>?\s*\*\*Full details:\*\*|---)/.test(l) && !/^\s*\[O\]/.test(l))
    .join("\n")
    .replace(/\[\[[^\]|\\]+(?:\\?\|([^\]]+))?\]\]/g, (w: string, alias?: string) => alias ?? w.replace(/^\[\[|\]\]$/g, "").split("/").pop() ?? w)
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "See the full doc.";
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

/** Summaries without an AI: the doc's opening lines. Entity docs are named after their heading. */
export function staticSummaries(reqs: SummaryRequest[]): SummaryResult[] {
  return reqs.map((r) => ({
    id: r.id,
    summary: excerpt(r.content),
    ...(r.type !== "doc" ? { name: r.title, aliases: [], linkNames: [r.title] } : {}),
  }));
}
