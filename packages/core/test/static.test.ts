import { test } from "node:test";
import assert from "node:assert/strict";
import { Session } from "../src/engine/session.ts";
import { GameProject } from "../src/engine/project.ts";
import { MemoryStorage } from "../src/engine/storage.ts";
import { ScriptedProvider, questionOrder, QUESTIONS } from "../src/ai/scripted.ts";
import { SPEC } from "../src/spec/index.ts";
import type { PanelState } from "../src/engine/types.ts";

const next = (s: Session, kinds: PanelState["kind"][]) =>
  new Promise<void>((res, rej) => {
    if (kinds.includes(s.state.kind)) return res();
    const t = setTimeout(() => rej(new Error(`timed out at ${s.state.kind}`)), 3000);
    const off = s.onChange((st) => {
      if (kinds.includes(st.kind)) { clearTimeout(t); off(); res(); }
      if (st.kind === "error") { clearTimeout(t); off(); rej(new Error((st as any).message)); }
    });
  });

test("the bank covers every subsection, 4+ per section, failure and saving on their own", () => {
  for (const s of SPEC.sections) {
    let n = 0;
    for (const sub of s.subsections) {
      const qs = QUESTIONS.subsections[sub.id] ?? [];
      assert.ok(qs.length >= 1, `${sub.id} has a question`);
      n += qs.length;
    }
    assert.ok(n >= 4, `section ${s.id} has ${n} questions`);
  }
  const ids = QUESTIONS.subsections["2.3"].map((q) => q.id);
  assert.ok(ids.includes("failure") && ids.includes("saving"));
});

test("a full static interview writes a GDD with every subsection; skips become [O]", async () => {
  const storage = new MemoryStorage();
  const project = new GameProject(storage, "Games/Ashen Reach");
  const s = Session.fresh("new", project, new ScriptedProvider({ kind: "new", title: "Ashen Reach" }), { platform: "Test", minQuestions: 4 }, { mode: "static" });
  void s.start("Working title: Ashen Reach\n\nBraindump: the sun went out");
  const total = questionOrder().length;
  for (let i = 0; i < total; i++) {
    await next(s, ["question"]);
    const st = s.state as Extract<PanelState, { kind: "question" }>;
    if (i === 0) assert.match(st.question, /one sentence/);
    if (i === 1) assert.equal(s.file.tracker?.current, "1 Overview");
    const before = s.state;
    void s.answer(st.topic === "Engine" ? "SKIPPED" : st.options[0]?.label ?? `Answer for ${st.topic}`);
    await new Promise((r) => setTimeout(r, 0));
    assert.notEqual(s.state, before);
  }
  await next(s, ["gddReady"]);
  const gdd = (s.state as Extract<PanelState, { kind: "gddReady" }>).change.after;
  for (const sec of SPEC.sections) for (const sub of sec.subsections) assert.ok(gdd.includes(`### ${sub.id} ${sub.title}`), sub.id);
  assert.match(gdd, /> \*\*Answer for Pitch\*\*/);
  assert.match(gdd, /\*\*Failure State:\*\* Back to the last checkpoint/);
  assert.match(gdd, /\*\*Engine:\*\* \[O\] Which engine, and why\?/);
  assert.match(gdd, /\*\*Skipped:\*\* \n- 6 Technical & Production Plan: 6\.1 Engine/);
  assert.match(gdd, /^---\ngame: "Ashen Reach"/);
  void s.saveGdd();
  await next(s, ["finished"]);
  assert.ok(storage.files.get("Games/Ashen Reach/GDD.md")!.includes("### 6.2 Asset Lists & Milestones"));
});

test("Proceed to end skips the rest", async () => {
  const project = new GameProject(new MemoryStorage(), "Games/Quick");
  const s = Session.fresh("new", project, new ScriptedProvider({ kind: "new", title: "Quick" }), { platform: "Test", minQuestions: 4 }, { mode: "static" });
  void s.start("Working title: Quick");
  await next(s, ["question"]);
  const first = (s.state as Extract<PanelState, { kind: "question" }>).toolId;
  void s.answer("A tiny game.");
  await new Promise<void>((res) => { const off = s.onChange((st) => { if (st.kind === "question" && st.toolId !== first) { off(); res(); } }); });
  void s.answer("PROCEED");
  await next(s, ["gddReady"]);
  const gdd = (s.state as Extract<PanelState, { kind: "gddReady" }>).change.after;
  assert.match(gdd, /> \*\*A tiny game\.\*\*/);
  assert.match(gdd, /\*\*Genre:\*\* \[O\]/);
  assert.equal((gdd.match(/\[O\] /g) ?? []).length, questionOrder().length - 1 + 1, "every other question skipped, plus the legend");
});

test("static Deepen asks only for missing sections and appends them", async () => {
  const storage = new MemoryStorage();
  storage.files.set("Games/A/characters/IVO.md", "---\ntype: character\nname: Ivo\n---\n# A - Ivo\n\n## Appearance\nShort, soot-stained.\n");
  const project = new GameProject(storage, "Games/A");
  const s = Session.fresh("deepen", project, new ScriptedProvider({ kind: "deepen", target: "characters/IVO.md", docType: "character", title: "A" }), { platform: "Test", minQuestions: 4 }, { mode: "static", target: "characters/IVO.md", docType: "character" });
  void s.start("Doc to deepen: characters/IVO.md");
  const topics: string[] = [];
  for (;;) {
    await next(s, ["question", "preview"]);
    if (s.state.kind === "preview") break;
    const st = s.state as Extract<PanelState, { kind: "question" }>;
    topics.push(st.topic);
    void s.answer(st.topic === "Outfit" ? "A leather apron." : "SKIPPED");
  }
  assert.ok(!topics.includes("Appearance") && !topics.includes("Name"), topics.join());
  assert.equal(topics[0], "Outfit");
  const st = s.state as Extract<PanelState, { kind: "preview" }>;
  assert.match(st.changes[0].after, /## Appearance\nShort, soot-stained\.\n\n## Outfit\nA leather apron\.\n$/);
  void s.applyChanges(["characters/IVO.md"]);
  await next(s, ["finished"]);
});

test("Extract without an AI uses the section's opening lines as the summary", async () => {
  const storage = new MemoryStorage();
  storage.files.set("Games/A/GDD.md", "# A - GDD\n\n### 3.3 Characters & Entities\n**Protagonist:**\n\nKael Varn, the last lantern-bearer. He carries the only flame left in Cinderhold.\n\n**Antagonist:** The Ash Regent.\n");
  const project = new GameProject(storage, "Games/A");
  const plan = await project.planExtract("GDD.md", { heading: "3.3 Characters & Entities" });
  const changes = await project.prepareExtract(plan, new ScriptedProvider({ kind: "new", title: "A" }), "Test");
  const gdd = changes.find((c) => c.path === "GDD.md")!.after;
  assert.match(gdd, /\n\nProtagonist: Kael Varn, the last lantern-bearer\. He carries the only flame left in Cinderhold\. Antagonist: The Ash Regent\.\n<!-- \/ihagi:extract -->/);
});
