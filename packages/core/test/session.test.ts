import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "../src/engine/session.ts";
import { GameProject } from "../src/engine/project.ts";
import { MemoryStorage } from "../src/engine/storage.ts";
import type { AIProvider, ChatRequest, ChatResponse, ContentBlock } from "../src/ai/types.ts";
import type { PanelState } from "../src/engine/types.ts";

/** Plays back scripted assistant turns and records what it was sent. */
class Script implements AIProvider {
  label = "script";
  sent: ChatRequest[] = [];
  constructor(private turns: ContentBlock[][]) {}
  async chat(req: ChatRequest): Promise<ChatResponse> {
    this.sent.push(structuredClone(req));
    const content = this.turns.shift();
    if (!content) throw new Error("script ran out");
    return { content, stopReason: "tool_use" };
  }
}
const use = (id: string, name: string, input: any): ContentBlock => ({ type: "tool_use", id, name, input });
const next = (s: Session, kind: PanelState["kind"]) =>
  new Promise<void>((res, rej) => {
    if (s.state.kind === kind) return res();
    const t = setTimeout(() => rej(new Error(`timed out waiting for ${kind}, at ${s.state.kind}`)), 2000);
    const off = s.onChange((st) => { if (st.kind === kind) { clearTimeout(t); off(); res(); } if (st.kind === "error") { clearTimeout(t); off(); rej(new Error((st as any).message)); } });
  });

test("a new-game interview: reading, question, GDD in parts, save", async () => {
  const storage = new MemoryStorage();
  const project = new GameProject(storage, "Games/Starfall");
  const ai = new Script([
    [use("r", "show_reading", { sections: [{ doc: "1 Overview", summary: "A cozy lighthouse game." }], focus: "Story & Mechanics", conflicts: [], cut_suggestions: [], near_empty: [], round_order: ["1 Overview"] })],
    [use("t", "update_tracker", { done: [], current: "1 Overview", pending: ["2 Gameplay"], detail: "Question 1 · min 4" }),
     use("q", "ask_question", { doc: "1.1 Elevator Pitch & Concept", topic: "Pitch", question: "Which pitch?", options: [{ label: "A", recommended: true }, { label: "B" }] })],
    [use("p1", "write_gdd_part", { part: "header", content: "# Starfall - Game Design Document" }),
     use("p2", "write_gdd_part", { part: "1", content: "## 1. Overview\n### 1.1 Elevator Pitch & Concept\n> **A**" }),
     use("rv", "review_gdd", { checks: ["ok"], skipped: [], picks: [] })],
    [use("p3", "write_gdd_part", { part: "2", content: "## 2. Core Gameplay & Mechanics" }),
     use("p4", "write_gdd_part", { part: "3", content: "## 3. World" }),
     use("p5", "write_gdd_part", { part: "4", content: "## 4. Levels" }),
     use("p6", "write_gdd_part", { part: "5", content: "## 5. Aesthetics" }),
     use("p7", "write_gdd_part", { part: "6", content: "## 6. Technical" }),
     use("p8", "write_gdd_part", { part: "footer", content: "**Skipped:** none" }),
     use("rv2", "review_gdd", { checks: ["ok"], skipped: [], picks: [] })],
    [use("f", "finish", { summary: "Done!" })],
  ]);
  const s = Session.fresh("new", project, ai, { platform: "Test", minQuestions: 4 });
  void s.start("Working title: Starfall\n\nBraindump: stars fall");

  await next(s, "reading");
  void s.readingDone("");
  await next(s, "question");
  assert.equal(s.file.tracker?.current, "1 Overview");
  void s.answer("A");

  // The first review is missing parts 2-6 and the footer: nothing is shown, Claude is told what's missing.
  await next(s, "gddReady");
  assert.match(JSON.stringify(ai.sent[3].messages.at(-1)), /GDD parts missing \(2, 3, 4, 5, 6, footer\)/);
  const st = s.state as Extract<PanelState, { kind: "gddReady" }>;
  assert.match(st.change.after, /^---\ngame: "Starfall"\n---\n# Starfall - Game Design Document\n\n## 1\. Overview/);
  assert.match(st.change.after, /## 6\. Technical\n\n\*\*Skipped:\*\* none\n$/);
  void s.saveGdd();
  await next(s, "finished");
  assert.equal(storage.files.get("Games/Starfall/GDD.md"), st.change.after);
  assert.ok(storage.files.has("Games/Starfall/.ihagi/session.json"), "session saved for resume");
});

test("summary blocks stay out of Claude's hands: Deepen proposals that keep the block apply cleanly", async () => {
  const storage = new MemoryStorage();
  storage.files.set("Games/Starfall/GDD.md", "# Starfall - GDD\n\n### 3.3 Characters & Entities\n<!-- ihagi:extract src=\"characters/WREN.md\" hash=\"00000000\" -->\n**Full details:** [[characters/WREN|Wren]]\n\nWren.\n<!-- /ihagi:extract -->\n");
  storage.files.set("Games/Starfall/characters/WREN.md", "---\ntype: character\nname: Wren\n---\n# Starfall - Wren\n\n## Appearance\nTall.\n");
  const project = new GameProject(storage, "Games/Starfall");
  const ai = new Script([
    [use("q", "ask_question", { doc: "characters/WREN.md", topic: "Outfit", question: "What does Wren wear?", options: [] })],
    [use("c", "propose_changes", { changes: [{ path: "characters/WREN.md", summary: "Outfit added", content: "---\ntype: character\nname: Wren\n---\n# Starfall - Wren\n\n## Appearance\nTall.\n\n## Outfit\nOilskin coat.\n" }] })],
    [use("f", "finish", { summary: "Deeper." })],
  ]);
  const s = Session.fresh("deepen", project, ai, { platform: "Test", minQuestions: 4 }, { target: "characters/WREN.md", docType: "character" });
  void s.start("Doc to deepen: characters/WREN.md");
  await next(s, "question");
  assert.match(ai.sent[0].system, /DEEPEN session/);
  assert.match(ai.sent[0].system, /Outfit \(clothing/);
  void s.answer("Oilskin coat");
  await next(s, "preview");
  const st = s.state as Extract<PanelState, { kind: "preview" }>;
  assert.deepEqual(st.changes.map((c) => c.path), ["characters/WREN.md", "GDD.md"]);
  assert.equal(st.changes[1].summary, "New links only");
  void s.applyChanges(["characters/WREN.md"]);
  await next(s, "finished");
  assert.match(storage.files.get("Games/Starfall/characters/WREN.md")!, /Oilskin coat/);
  // The summary is now stale: Regenerate will pick it up.
  assert.deepEqual((await project.staleSummaries()).stale, [{ parent: "GDD.md", child: "characters/WREN.md" }]);
});

const asked = (s: Session, q: string) =>
  new Promise<void>((res, rej) => {
    const ok = () => s.state.kind === "question" && (s.state as any).question === q;
    if (ok()) return res();
    const t = setTimeout(() => rej(new Error(`timed out waiting for "${q}"`)), 2000);
    const off = s.onChange(() => { if (ok()) { clearTimeout(t); off(); res(); } });
  });

test("Back reopens the last question with its answer, and the AI only sees the new answer", async () => {
  const storage = new MemoryStorage();
  const project = new GameProject(storage, "Games/Starfall");
  const q1 = [use("t1", "update_tracker", { done: [], current: "1 Overview", pending: [], detail: "Question 1 · min 4" }),
    use("q1", "ask_question", { doc: "1.1", topic: "Pitch", question: "Which pitch?", options: [{ label: "A", recommended: true }, { label: "B" }] })];
  const q2 = [use("q2", "ask_question", { doc: "1.2", topic: "Pillars", question: "Which goal?", options: [] })];
  const ai = new Script([q1, q2, q2]);
  const s = Session.fresh("new", project, ai, { platform: "Test", minQuestions: 4 });
  void s.start("Working title: Starfall\n\nBraindump: stars fall");

  await next(s, "question");
  assert.equal(s.file.tracker?.detail, "Question 1", "min 4 dropped");
  assert.equal((s.state as any).canGoBack, false);
  void s.answer("B");
  await asked(s, "Which goal?");
  assert.equal((s.state as any).canGoBack, true);

  await new Promise((r) => setTimeout(r, 0)); // let the AI loop finish its turn
  await s.back();
  const st = s.state as Extract<PanelState, { kind: "question" }>;
  assert.equal(st.question, "Which pitch?");
  assert.equal(st.previous, "B");
  assert.equal(st.canGoBack, false);

  void s.answer("A");
  await asked(s, "Which goal?");
  const sent = JSON.stringify(ai.sent[2].messages);
  assert.match(sent, /"content":"A"/);
  assert.doesNotMatch(sent, /"content":"B"/, "the old answer is gone");
  assert.doesNotMatch(sent, /Which goal\?/, "the AI's later turn is gone");
});
