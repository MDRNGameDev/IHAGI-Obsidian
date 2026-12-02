import { buildSystemPrompt, type PromptOptions } from "../ai/prompt";
import { loadingLines } from "./loading";
import { PAUSING_TOOLS, TOOLS } from "../ai/tools";
import type { AIProvider, ContentBlock, ToolUseBlock } from "../ai/types";
import type { Issue } from "../linking/consistency";
import type { GameProject } from "./project";
import type { BackPoint, DocChange, PanelState, QuestionOption, ReadingSection, SessionFile, SessionKind, Tracker } from "./types";

/** Everything a tool call can carry. The AI may leave any field out, so every one is optional. */
interface ToolInput {
  done?: string[]; current?: string; pending?: string[]; detail?: string; sub_items?: Tracker["subItems"];
  part?: string; content?: string; path?: string;
  sections?: ReadingSection[]; focus?: string; conflicts?: string[]; cut_suggestions?: string[]; round_order?: string[]; near_empty?: string[];
  doc?: string; topic?: string; question?: string; options?: QuestionOption[]; allow_other?: boolean; multiline?: boolean;
  intro?: string; columns?: string[]; entries?: { id?: string | number; fields?: Record<string, string> }[];
  checks?: string[]; skipped?: string[]; picks?: string[];
  changes?: { path: string; content?: string; summary?: string }[];
  summary?: string;
}

type Listener = (s: PanelState, session: Session) => void;

const GDD_ORDER = ["header", "1", "2", "3", "4", "5", "6", "footer"];
/** How many answered questions Back can step through. */
const BACK_LIMIT = 30;
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
/** Older sessions (and some models) add "· min 4" to the question count; it's noise to the developer. */
const cleanDetail = (d?: string) => d?.replace(/\s*[·•,-]?\s*min(imum)?\s*\d+\s*$/i, "").trim() || undefined;

/**
 * Runs one job against the AI: a new-game interview, a Deepen interview or an Update.
 * The AI drives the skill through tools; tools that need the developer pause the loop and
 * become a panel screen. The whole conversation is saved so it can be resumed on any device.
 * No platform code in here: the panel subscribes with onChange and calls the methods below.
 */
export class Session {
  state: PanelState = { kind: "idle" };
  private listeners = new Set<Listener>();
  private busy = false;
  /** An answer arrived while the loop was busy: run again once it finishes. */
  private rerun = false;
  private planned: DocChange[] = [];
  private issues: Issue[] = [];

  constructor(public file: SessionFile, public project: GameProject, private provider: AIProvider, private opts: PromptOptions) {}

  static fresh(
    kind: SessionKind, project: GameProject, provider: AIProvider, opts: PromptOptions,
    extra: { target?: string; request?: string; docType?: string; mode?: "static" | "ai"; runId?: string } = {},
  ): Session {
    const file: SessionFile = {
      version: 2, kind, title: project.title, folder: project.folder, messages: [],
      pendingTools: [], collectedResults: [], ...extra, updatedAt: new Date().toISOString(),
    };
    return new Session(file, project, provider, opts);
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(s: PanelState) {
    this.state = s;
    for (const l of this.listeners) l(s, this);
  }

  private save() {
    return this.project.saveSession(this.file);
  }

  async start(firstMessage: string) {
    this.file.messages.push({ role: "user", content: firstMessage });
    await this.save();
    await this.run();
  }

  async resume() {
    if (this.file.finished) return this.set({ kind: "finished", text: "This session is finished." });
    if (this.file.pendingTools.length) return this.showPending();
    const last = this.file.messages[this.file.messages.length - 1];
    if (last?.role === "user") return this.run();
    this.set({ kind: "message", text: textOf(last?.content ?? []) || "Ready when you are." });
  }

  retry() { void this.run(); }

  // ---------------------------------------------------------------- the loop

  private async run() {
    if (this.busy) return;
    this.busy = true;
    this.rerun = false;
    try {
      for (;;) {
        const lines = loadingLines({ current: this.file.tracker?.current, kind: this.file.kind, docType: this.file.docType });
        this.set({ kind: "thinking", label: lines[0], lines });
        const res = await this.provider.chat({
          system: buildSystemPrompt(this.opts, this.file.kind, this.file.docType),
          messages: this.file.messages,
          tools: TOOLS,
          maxTokens: 16000,
        });
        if (res.stopReason === "max_tokens") throw new Error("The AI's reply was cut off (too long). Press Retry.");
        this.file.messages.push({ role: "assistant", content: res.content });
        const uses = res.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
        if (!uses.length) {
          await this.save();
          return this.set({ kind: "message", text: textOf(res.content) || "…" });
        }
        this.file.pendingTools = [];
        this.file.collectedResults = [];
        for (const u of uses) {
          if (PAUSING_TOOLS.has(u.name)) this.file.pendingTools.push(u);
          else this.file.collectedResults.push({ type: "tool_result", tool_use_id: u.id, content: await this.runInstant(u) });
        }
        if (!this.file.pendingTools.length) {
          this.flush();
          await this.save();
          continue;
        }
        await this.save();
        await this.showPending();
        return;
      }
    } catch (e) {
      this.set({ kind: "error", message: (e as Error).message });
    } finally {
      this.busy = false;
      if (this.rerun) void this.run();
    }
  }

  private flush() {
    this.file.messages.push({ role: "user", content: this.file.collectedResults });
    this.file.collectedResults = [];
  }

  private async runInstant(u: ToolUseBlock): Promise<string> {
    const i = (u.input ?? {}) as ToolInput;
    switch (u.name) {
      case "update_tracker":
        this.file.tracker = { done: i.done ?? [], current: i.current ?? "", pending: i.pending ?? [], detail: cleanDetail(i.detail), subItems: i.sub_items };
        return "ok";
      case "write_gdd_part":
        if (!GDD_ORDER.includes(String(i.part))) return `Unknown part ${i.part}. Use one of ${GDD_ORDER.join(", ")}.`;
        this.file.gddParts = { ...(this.file.gddParts ?? {}), [String(i.part)]: String(i.content ?? "").trim() };
        return "ok";
      case "read_doc":
        return (await this.project.read(String(i.path))) ?? "NOT FOUND";
      default:
        return `Unknown tool ${u.name}`;
    }
  }

  private assembledGdd(): { text: string; missing: string[] } {
    const parts = this.file.gddParts ?? {};
    const missing = GDD_ORDER.filter((p) => !parts[p]);
    return { text: GDD_ORDER.filter((p) => parts[p]).map((p) => parts[p]).join("\n\n") + "\n", missing };
  }

  private async showPending(): Promise<void> {
    const u = this.file.pendingTools[0];
    const i = (u.input ?? {}) as ToolInput;
    switch (u.name) {
      case "show_reading":
        return this.set({
          kind: "reading", toolId: u.id, sections: i.sections ?? [], focus: i.focus ?? "", conflicts: i.conflicts ?? [],
          cutSuggestions: i.cut_suggestions ?? [], roundOrder: i.round_order ?? [], nearEmpty: i.near_empty ?? [],
        });
      case "ask_question":
        return this.set({
          kind: "question", toolId: u.id, doc: i.doc ?? "", topic: i.topic ?? "", question: i.question ?? "",
          options: i.options ?? [], allowOther: i.allow_other !== false, userEcho: this.lastAnswer(), multiline: !!i.multiline,
          canGoBack: !!this.file.backStack?.length, previous: this.reopened,
        });
      case "propose_drafts":
        return this.set({
          kind: "drafts", toolId: u.id, doc: i.doc ?? "", intro: i.intro ?? "", columns: i.columns ?? [],
          entries: (i.entries ?? []).map((e, n) => ({ id: String(e.id ?? n), fields: e.fields ?? {} })),
        });
      case "review_gdd": {
        const { text, missing } = this.assembledGdd();
        if (missing.length) return this.autoAnswer(`Not shown yet: GDD parts missing (${missing.join(", ")}). Write them with write_gdd_part, then call review_gdd again.`);
        this.set({ kind: "thinking", label: "Linking names…" });
        this.planned = await this.project.planChanges([{ path: "GDD.md", content: text, summary: "Your GDD" }]);
        const change = this.planned.find((c) => c.path === "GDD.md") ?? { path: "GDD.md", summary: "No changes", before: text, after: text };
        this.issues = await this.project.issuesAfter(this.planned.length ? this.planned : [change]);
        return this.set({ kind: "gddReady", toolId: u.id, change, checks: i.checks ?? [], skipped: i.skipped ?? [], picks: i.picks ?? [], issues: this.issues.map((x) => x.message) });
      }
      case "propose_changes": {
        this.set({ kind: "thinking", label: "Preparing the preview…" });
        this.planned = await this.project.planChanges((i.changes ?? []).map((c) => ({ path: c.path, content: c.content ?? "", summary: c.summary ?? "" })));
        this.issues = await this.project.issuesAfter(this.planned);
        // The first time a proposal leaves a mismatch, send it straight back so the developer sees a matching set.
        if (this.issues.length && (this.file.consistencyRetries ?? 0) < 1) {
          this.file.consistencyRetries = (this.file.consistencyRetries ?? 0) + 1;
          this.set({ kind: "thinking", label: "Matching both sides of relationships…" });
          const content = JSON.stringify({
            applied: [], skipped: this.planned.map((c) => c.path), shown_to_developer: false,
            consistency_issues: this.issues.map((x) => ({ problem: x.message, docs: x.docs })),
            instruction: "Nothing was shown or written. Call propose_changes again with every doc from before, plus the other side of each issue, so both sides match.",
          });
          this.planned = [];
          this.issues = [];
          return this.autoAnswer(content);
        }
        return this.set({ kind: "preview", toolId: u.id, request: this.file.request ?? "", changes: this.planned, issues: this.issues.map((x) => x.message) });
      }
      case "finish":
        this.file.finished = true;
        this.file.pendingTools = [];
        await this.save();
        return this.set({ kind: "finished", text: i.summary ?? "Done." });
    }
  }

  private lastAnswer(): string | undefined {
    for (let k = this.file.messages.length - 1; k >= 0; k--) {
      const m = this.file.messages[k];
      if (m.role !== "user" || typeof m.content === "string") continue;
      const r = m.content.find((b) => b.type === "tool_result");
      if (r && r.type === "tool_result" && !r.content.startsWith("{") && !/^(ok|SAVED|REFINE:|Not shown)/.test(r.content)) return r.content;
      return undefined;
    }
    return undefined;
  }

  /** Answer the waiting tool call for the developer and carry on. */
  private async resolve(content: string) {
    const u = this.file.pendingTools.shift();
    if (!u) return;
    this.file.collectedResults.push({ type: "tool_result", tool_use_id: u.id, content });
    await this.save();
    if (this.file.pendingTools.length) return this.showPending();
    this.flush();
    await this.save();
    await this.run();
  }

  /** Answer without the developer, from inside showPending (the loop may still be running). */
  private async autoAnswer(content: string): Promise<void> {
    const u = this.file.pendingTools.shift();
    if (!u) return;
    this.file.collectedResults.push({ type: "tool_result", tool_use_id: u.id, content });
    if (this.file.pendingTools.length) { await this.save(); return this.showPending(); }
    this.flush();
    await this.save();
    // The loop may still be running (this is called from inside it): it picks this up when it finishes.
    this.rerun = true;
    if (!this.busy) void this.run();
  }

  // ---------------------------------------------------------------- what the panel calls

  /** The answer given before, shown once on a question reopened with Back. */
  private reopened?: string;

  answer(text: string) {
    if (this.file.pendingTools[0]?.name === "ask_question") {
      const point: BackPoint = {
        messageCount: this.file.messages.length,
        pendingTools: clone(this.file.pendingTools),
        collectedResults: clone(this.file.collectedResults),
        tracker: clone(this.file.tracker),
        gddParts: clone(this.file.gddParts),
        answer: text,
      };
      this.file.backStack = [...(this.file.backStack ?? []), point].slice(-BACK_LIMIT);
    }
    this.reopened = undefined;
    return this.resolve(text);
  }

  /** Reopen the last answered question, as it stood, so it can be answered again. */
  async back() {
    if (this.busy) return;
    const point = this.file.backStack?.pop();
    if (!point) return;
    this.file.messages = this.file.messages.slice(0, point.messageCount);
    this.file.pendingTools = point.pendingTools;
    this.file.collectedResults = point.collectedResults;
    this.file.tracker = point.tracker;
    this.file.gddParts = point.gddParts;
    this.file.finished = false;
    this.planned = [];
    this.issues = [];
    this.reopened = point.answer;
    await this.save();
    await this.showPending();
  }

  readingDone(corrections: string) {
    return this.resolve(JSON.stringify({ corrections: corrections || "none — the reading is right" }));
  }

  draftsDone(approved: { id: string; fields: Record<string, string> }[], dropped: string[]) {
    return this.resolve(JSON.stringify({ approved, dropped }));
  }

  async saveGdd() {
    await this.project.apply(this.planned);
    const issues = this.issues;
    this.planned = [];
    this.issues = [];
    if (!issues.length) return this.resolve("SAVED");
    return this.resolve("SAVED. The consistency check found mismatches with docs that already exist:\n" + issues.map((x) => `- ${x.message}`).join("\n"));
  }

  refineGdd(note: string) {
    this.planned = [];
    return this.resolve(`REFINE: ${note || "The developer wants to keep refining. Ask what to change."}`);
  }

  askFix() {
    const content = JSON.stringify({
      applied: [], skipped: this.planned.map((c) => c.path), developer_asked_to_fix: true,
      consistency_issues: this.issues.map((x) => ({ problem: x.message, docs: x.docs })),
      instruction: "Nothing was written. Fix these so both sides match (ask if it's unclear which side is right), then call propose_changes again with every doc.",
    });
    this.planned = [];
    this.issues = [];
    this.file.consistencyRetries = 0;
    return this.resolve(content);
  }

  async applyChanges(paths: string[]) {
    this.file.consistencyRetries = 0;
    this.issues = [];
    const chosen = this.planned.filter((c) => paths.includes(c.path));
    await this.project.apply(chosen);
    if (this.file.kind === "update" && this.file.request && chosen.length) await this.project.appendUpdateLog(this.file.request, chosen);
    const skipped = this.planned.filter((c) => !paths.includes(c.path)).map((c) => c.path);
    this.planned = [];
    return this.resolve(JSON.stringify({ applied: chosen.map((c) => c.path), skipped }));
  }

  async reply(text: string) {
    this.file.messages.push({ role: "user", content: text });
    await this.save();
    await this.run();
  }
}

function textOf(blocks: ContentBlock[] | string): string {
  if (typeof blocks === "string") return blocks;
  return blocks.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n").trim();
}
