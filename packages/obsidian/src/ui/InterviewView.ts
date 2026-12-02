import { ItemView, MarkdownRenderer, Menu, setIcon, WorkspaceLeaf } from "obsidian";
import { busy } from "./busy";
import { compactDiff, lineDiff, type DocChange, type PanelState, type Session, type Tracker } from "@ihagi/core";
import { imageInput } from "./modals";

export const VIEW_TYPE = "ihagi-interview";

export interface HomeGame {
  folder: string;
  title: string;
  coverSrc: string | null;
  hasGdd: boolean;
  docCount: number;
  /** e.g. "2 Core Gameplay · Question 3 · min 4" when an interview is unfinished */
  unfinished: string | null;
  /** Summaries whose extracted doc changed since they were written */
  staleSummaries: number;
}

export interface HomeActions {
  newIdea(): void;
  openGallery(): void;
  games(): Promise<HomeGame[]>;
  resume(folder: string): void;
  update(folder: string): void;
  extract(folder: string): void;
  deepen(folder: string): void;
  regenerate(folder: string): void;
  check(folder: string): void;
  cover(folder: string): void;
  openDoc(folder: string, rel: string): void;
}

/** Screens for jobs that aren't interviews (extract, regenerate). */
export type JobScreen =
  | { kind: "working"; title: string; label: string }
  | { kind: "error"; title: string; message: string; retry?: () => void }
  | { kind: "preview"; title: string; intro: string; changes: DocChange[]; issues: string[]; applyLabel: string; onApply: (paths: string[]) => void | Promise<void> }
  | { kind: "done"; title: string; text: string; actions: { label: string; primary?: boolean; run: () => void }[] };

type FormMode =
  | { kind: "braindump"; title: string; text: string; cover?: File | null; onSubmit: (title: string, text: string, cover: File | null) => void | Promise<void>; onUseNote: () => void | Promise<void> }
  | { kind: "update"; game: string; onSubmit: (text: string) => void }
  | { kind: "job"; screen: JobScreen };

/** The side panel: every interview screen is rendered here. */
export class InterviewView extends ItemView {
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private form: FormMode | null = null;
  onStatus: (text: string) => void = () => {};
  home: HomeActions | null = null;
  /** Why the AI can't be used right now (e.g. Free plan with no API key), or null when it can. */
  keyProblem: () => string | null = () => null;
  /** New sessions will use the static question bank (Free, no key). */
  staticMode: () => boolean = () => false;
  openSettings: () => void = () => {};
  /** Extra buttons on the finished screen (e.g. "Regenerate GDD" when summaries went stale). */
  afterFinish: ((session: Session) => Promise<{ label: string; primary?: boolean; run: () => void }[]>) | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "I Have a Game Idea"; }
  getIcon() { return "gamepad-2"; }

  async onOpen() { this.render(); }
  async onClose() { this.unsubscribe?.(); this.stopLoadingLines(); }

  /** Cycles the loading lines while the AI works; cleared on every render. */
  private loadingTimer: number | null = null;
  private stopLoadingLines() {
    if (this.loadingTimer !== null) window.clearInterval(this.loadingTimer);
    this.loadingTimer = null;
  }

  showJob(screen: JobScreen) {
    this.showForm({ kind: "job", screen });
  }

  showForm(form: FormMode) {
    this.detach();
    this.form = form;
    this.render();
  }

  /** Back to the home screen. A running session stays saved and can be resumed from there. */
  /** Re-render the braindump screen after settings change (typed text is kept). */
  refreshForm() {
    if (this.form?.kind === "braindump") this.render();
  }

  showHome() {
    this.detach();
    this.form = null;
    this.render();
  }

  attach(session: Session) {
    this.detach();
    this.form = null;
    this.session = session;
    this.unsubscribe = session.onChange(() => this.render());
    this.render();
  }

  private detach() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.session = null;
  }

  // ---------------------------------------------------------------- rendering

  private render() {
    const root = this.contentEl;
    this.stopLoadingLines();
    root.empty();
    root.addClass("ihagi");
    if (this.form) {
      if (this.form.kind === "braindump") return this.renderBraindump(root, this.form);
      if (this.form.kind === "update") return this.renderUpdateForm(root, this.form);
      return this.renderJob(root, this.form.screen);
    }
    const s = this.session;
    if (!s) return this.renderHome(root);
    this.renderHeader(root, s);
    const st = s.state;
    this.onStatus(statusText(s.file.tracker, st));
    switch (st.kind) {
      case "idle":
      case "thinking": return this.renderThinking(root, st.kind === "thinking" ? st.label : "Starting…", st.kind === "thinking" ? st.lines : undefined);
      case "error": return this.renderError(root, st.message, s);
      case "reading": return this.renderReading(root, st, s);
      case "question": return this.renderQuestion(root, st, s);
      case "drafts": return this.renderDrafts(root, st, s);
      case "gddReady": return this.renderGddReady(root, st, s);
      case "preview": return this.renderPreview(root, st, s);
      case "message": return this.renderMessage(root, st.text, s);
      case "finished": return this.renderFinished(root, st.text);
    }
  }

  private renderHome(root: HTMLElement) {
    this.onStatus("");
    const h = root.createDiv("ihagi-header");
    h.createEl("h3", { text: "I Have a Game Idea" });
    const top = h.createDiv("ihagi-row-buttons");
    const ni = button(top, "New idea", true, () => this.home?.newIdea());
    iconLabel(ni, "plus");
    const gal = button(top, "Games gallery", false, () => this.home?.openGallery());
    iconLabel(gal, "layout-grid");

    const b = root.createDiv("ihagi-body");
    b.createEl("h4", { cls: "ihagi-home-heading", text: "Your games" });
    const list = b.createDiv("ihagi-games");
    list.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Loading…" });
    if (!this.home) return;
    void this.home.games().then((games) => {
      list.empty();
      if (!games.length) {
        list.createEl("p", { cls: "ihagi-muted", text: "No games yet. Press New idea and write a braindump to start." });
        return;
      }
      for (const g of games) this.renderGameRow(list, g);
    });
  }

  private renderGameRow(list: HTMLElement, g: HomeGame) {
    const h = this.home!;
    const row = list.createDiv("ihagi-game");
    const thumb = row.createDiv("ihagi-game-cover");
    if (g.coverSrc) thumb.createEl("img", { attr: { src: g.coverSrc, alt: "" } });
    else setIcon(thumb, "image");
    thumb.setAttr("role", "button");
    thumb.setAttr("aria-label", `Set cover art for ${g.title}`);
    thumb.setAttr("tabindex", "0");
    thumb.onclick = () => h.cover(g.folder);
    thumb.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); h.cover(g.folder); } };

    const info = row.createDiv("ihagi-game-info");
    info.createEl("b", { text: g.title });
    info.createSpan({
      cls: "ihagi-muted ihagi-small",
      text: g.unfinished
        ? `Unfinished · ${g.unfinished}`
        : `${g.docCount} doc${g.docCount === 1 ? "" : "s"}${g.hasGdd ? "" : " · no GDD yet"}${g.staleSummaries ? ` · ${g.staleSummaries} summar${g.staleSummaries === 1 ? "y" : "ies"} out of date` : ""}`,
    });
    const actions = info.createDiv("ihagi-row-buttons");
    const staticMode = this.staticMode();
    if (g.unfinished) button(actions, "Resume", true, () => h.resume(g.folder));
    else if (!staticMode) button(actions, "Update idea", true, () => h.update(g.folder));
    else if (g.hasGdd) button(actions, "Extract a section", true, () => h.extract(g.folder));
    if (g.staleSummaries && !g.unfinished) button(actions, "Regenerate GDD", false, () => h.regenerate(g.folder));
    if (g.hasGdd) button(actions, "Open GDD", false, () => h.openDoc(g.folder, "GDD.md"));
    const more = actions.createEl("button", { cls: "clickable-icon ihagi-more", attr: { "aria-label": `More actions for ${g.title}` } });
    setIcon(more, "more-horizontal");
    more.onclick = (e) => {
      const m = new Menu();
      if (g.unfinished && !staticMode) m.addItem((i) => i.setTitle("Update idea").setIcon("pencil").onClick(() => h.update(g.folder)));
      m.addItem((i) => i.setTitle("Extract a section…").setIcon("scissors").onClick(() => h.extract(g.folder)));
      m.addItem((i) => i.setTitle("Deepen a doc…").setIcon("layers").onClick(() => h.deepen(g.folder)));
      m.addItem((i) => i.setTitle("Regenerate GDD").setIcon("refresh-cw").onClick(() => h.regenerate(g.folder)));
      m.addItem((i) => i.setTitle("Check relationships").setIcon("link").onClick(() => h.check(g.folder)));
      m.addItem((i) => i.setTitle("Set cover art").setIcon("image").onClick(() => h.cover(g.folder)));
      m.addSeparator();
      m.addItem((i) => i.setTitle("Open braindump").setIcon("file-text").onClick(() => h.openDoc(g.folder, "BRAINDUMP.md")));
      m.showAtMouseEvent(e);
    };
  }

  private renderHeader(root: HTMLElement, s: Session) {
    const h = root.createDiv("ihagi-header");
    const t = s.file.tracker;
    const top = h.createDiv("ihagi-row");
    const left = top.createDiv("ihagi-row ihagi-left");
    homeButton(left, () => this.showHome(), "Home (your progress is saved)");
    left.createSpan({ cls: "ihagi-kicker", text: t?.current ? t.current : s.file.title });
    const detail = cleanDetail(t?.detail);
    if (detail) top.createSpan({ cls: "ihagi-muted", text: detail });
    if (t) {
      const total = t.done.length + 1 + t.pending.length;
      const bar = h.createDiv({ cls: "ihagi-progress", attr: { role: "progressbar", "aria-label": "Interview progress", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(t.done.length) } });
      for (let k = 0; k < total; k++) bar.createSpan({ cls: k < t.done.length ? "done" : k === t.done.length ? "current" : "" });
      if (t.subItems?.length) {
        const chips = h.createDiv("ihagi-chips");
        for (const it of t.subItems) chips.createSpan({ cls: `ihagi-chip ${it.state}`, text: it.name });
      }
      h.createEl("p", {
        cls: "ihagi-muted ihagi-small",
        text: `Done: ${t.done.join(", ") || "none"} · Now: ${t.current} · Next: ${t.pending.slice(0, 3).join(", ")}${t.pending.length > 3 ? "…" : ""}`,
      });
    }
  }

  private renderThinking(root: HTMLElement, label: string, lines?: string[]) {
    const b = root.createDiv("ihagi-body ihagi-center");
    b.createDiv("ihagi-spinner");
    const p = b.createEl("p", { cls: "ihagi-muted ihagi-loading-line", text: label, attr: { "aria-live": "polite" } });
    if (!lines || lines.length < 2) return;
    // Start somewhere different each time, then move on every few seconds with a quick fade.
    let i = Math.floor(Math.random() * lines.length);
    p.setText(lines[i]);
    this.loadingTimer = window.setInterval(() => {
      p.addClass("is-fading");
      window.setTimeout(() => {
        i = (i + 1) % lines.length;
        p.setText(lines[i]);
        p.removeClass("is-fading");
      }, 250);
    }, 2800);
  }

  private renderError(root: HTMLElement, message: string, s: Session) {
    const b = root.createDiv("ihagi-body");
    b.createDiv({ cls: "ihagi-callout warn", text: message });
    const f = root.createDiv("ihagi-footer");
    button(f, "Retry", true, () => s.retry());
  }

  private renderBraindump(root: HTMLElement, form: Extract<FormMode, { kind: "braindump" }>) {
    const h = root.createDiv("ihagi-header");
    const bt = h.createDiv("ihagi-row ihagi-left");
    homeButton(bt, () => this.showHome(), "Back to home");
    bt.createSpan({ cls: "ihagi-kicker", text: "New idea · step 1 of 2" });
    h.createEl("h3", { text: "Dump everything you've got" });
    h.createEl("p", {
      cls: "ihagi-muted ihagi-small",
      text: this.staticMode()
        ? "Static interview: a fixed set of questions for every GDD section. Your braindump is saved with the game so you can refer to it as you answer."
        : "Messy, out of order, contradictory: all fine. I'll only ask about the gaps.",
    });
    const b = root.createDiv("ihagi-body");
    const titleIn = field(b, "Working title", "input") as HTMLInputElement;
    titleIn.value = form.title;
    titleIn.oninput = () => (form.title = titleIn.value);
    const dump = field(b, "Braindump", "textarea") as HTMLTextAreaElement;
    dump.value = form.text;
    dump.oninput = () => (form.text = dump.value);
    dump.rows = 14;
    b.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Tip: dictation works. Just talk it through." });
    let cover: File | null = form.cover ?? null;
    const coverWrap = b.createDiv("ihagi-field");
    coverWrap.createSpan({ cls: "ihagi-field-label", text: "Cover art (optional)" });
    const coverRow = coverWrap.createDiv("ihagi-row");
    const coverName = coverRow.createSpan({ cls: "ihagi-muted ihagi-small", text: cover ? cover.name : "Shown on the game's card in your Games gallery." });
    imageInput(coverRow, "Choose image", (f) => { cover = f; form.cover = f; coverName.setText(f.name); });
    const problem = this.keyProblem();
    if (problem) {
      const box = root.createDiv({ cls: "ihagi-callout warn ihagi-key-callout", attr: { role: "status" } });
      box.createDiv({ text: problem });
      button(box.createDiv("ihagi-row-buttons"), "Open settings", false, () => this.openSettings());
    }
    const f = root.createDiv("ihagi-footer");
    button(f, "Use a note instead", false, () => void form.onUseNote());
    const startLabel = this.staticMode() ? "Starting…" : "Reading your idea…";
    const read = button(f, this.staticMode() ? "Start interview" : "Read my idea", true, async () => {
      if (this.keyProblem() || read.disabled) return;
      if (!dump.value.trim()) return dump.focus();
      const done = busy(read, startLabel);
      try {
        await form.onSubmit(titleIn.value.trim() || "Untitled game", dump.value, cover);
      } finally {
        // The panel usually moves on to the interview; if it stayed here (e.g. an error), give the button back.
        if (read.isConnected) done();
      }
    });
    if (problem) {
      read.disabled = true;
      read.setAttr("aria-disabled", "true");
      read.setAttr("title", problem);
    }
  }

  private renderUpdateForm(root: HTMLElement, form: Extract<FormMode, { kind: "update" }>) {
    const h = root.createDiv("ihagi-header");
    const bt = h.createDiv("ihagi-row ihagi-left");
    homeButton(bt, () => this.showHome(), "Back to home");
    bt.createSpan({ cls: "ihagi-kicker", text: `Update idea · ${form.game}` });
    h.createEl("h3", { text: "What changed?" });
    h.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Describe it in your own words. Every affected doc gets a before → after preview first." });
    const b = root.createDiv("ihagi-body");
    const ta = field(b, "Update", "textarea") as HTMLTextAreaElement;
    ta.rows = 8;
    ta.placeholder = "The keeper is a ghost now, and there's no crafting anymore.";
    const f = root.createDiv("ihagi-footer");
    button(f, "Find affected docs", true, () => ta.value.trim() ? form.onSubmit(ta.value.trim()) : ta.focus());
  }

  private renderReading(root: HTMLElement, st: Extract<PanelState, { kind: "reading" }>, s: Session) {
    const b = root.createDiv("ihagi-body");
    b.createSpan({ cls: "ihagi-kicker", text: "New idea · step 2 of 2" });
    b.createEl("h3", { text: "How I read your idea" });
    b.createEl("p", { cls: "ihagi-muted", text: `Focus: ${st.focus}` });
    const list = b.createDiv("ihagi-reading");
    for (const sec of st.sections) {
      const row = list.createDiv("ihagi-reading-row");
      row.createEl("b", { text: sec.doc });
      row.createSpan({ text: sec.summary });
    }
    for (const c of st.conflicts) b.createDiv({ cls: "ihagi-callout warn", text: `Conflict: ${c}` });
    for (const c of st.cutSuggestions) b.createDiv({ cls: "ihagi-callout", text: `Doesn't serve a pillar yet: ${c}` });

    if (st.nearEmpty.length) {
      b.createEl("h4", { text: "Likely near-empty" });
      const ul = b.createEl("ul", { cls: "ihagi-small" });
      for (const n of st.nearEmpty) ul.createEl("li", { text: n });
    }
    if (st.roundOrder.length) {
      b.createEl("h4", { text: "Round order" });
      const ol = b.createEl("ol", { cls: "ihagi-small" });
      for (const r of st.roundOrder) ol.createEl("li", { text: r });
    }
    const corr = field(b, "Anything I got wrong? (optional)", "textarea") as HTMLTextAreaElement;
    corr.rows = 3;
    const f = root.createDiv("ihagi-footer");
    button(f, "Start interview", true, () => void s.readingDone(corr.value.trim()));
  }

  private renderQuestion(root: HTMLElement, st: Extract<PanelState, { kind: "question" }>, s: Session) {
    const b = root.createDiv("ihagi-body");
    if (st.userEcho) b.createDiv({ cls: "ihagi-bubble me", text: st.userEcho });
    b.createSpan({ cls: "ihagi-tag", text: `[${st.doc}] ${st.topic}` });
    withSwatches(b.createEl("p", { cls: "ihagi-question" }), st.question);

    const name = `q-${st.toolId}`;
    let chosen: string | null = null;
    const opts = b.createDiv("ihagi-options");
    // Reopened with Back: start from what they answered before, else from the recommended option.
    const prev = st.previous && !/^(SKIPPED|YOU_DECIDE|PROCEED)$/.test(st.previous) ? st.previous : undefined;
    const prevIdx = prev ? st.options.findIndex((o) => o.label === prev) : -1;
    const rec = prev ? prevIdx : st.options.findIndex((o) => o.recommended);
    st.options.forEach((o, idx) => {
      const lab = opts.createEl("label", { cls: "ihagi-opt" });
      const r = lab.createEl("input", { type: "radio", attr: { name } });
      if (idx === (rec >= 0 ? rec : -1)) { r.checked = true; chosen = o.label; lab.addClass("selected"); }
      r.onchange = () => { chosen = o.label; opts.querySelectorAll(".ihagi-opt").forEach((e) => e.removeClass("selected")); lab.addClass("selected"); };
      const t = withSwatches(lab.createSpan(), o.label);
      if (o.recommended) t.createEl("strong", { text: " (Recommended)" });
    });
    let other: HTMLTextAreaElement | null = null;
    if (st.allowOther || st.options.length === 0) {
      const lab = opts.createEl("label", { cls: "ihagi-opt ihagi-other" });
      let r: HTMLInputElement | null = null;
      if (st.options.length) {
        r = lab.createEl("input", { type: "radio", attr: { name } });
        r.onchange = () => { chosen = null; opts.querySelectorAll(".ihagi-opt").forEach((e) => e.removeClass("selected")); lab.addClass("selected"); other?.focus(); };
      }
      const wrap = lab.createDiv("ihagi-grow");
      if (st.options.length) wrap.createSpan({ text: "Something else" });
      other = wrap.createEl("textarea", { attr: { rows: st.options.length ? "2" : st.multiline ? "7" : "4", placeholder: st.options.length ? "Type your own answer" : "Type your answer", "aria-label": "Your own answer" } });
      other.oninput = () => { if (r && other!.value) { r.checked = true; chosen = null; } };
      if (prev && prevIdx < 0) {
        other.value = prev;
        if (r) { r.checked = true; chosen = null; lab.addClass("selected"); }
      }
    }
    const f = root.createDiv("ihagi-footer");
    const row = f.createDiv("ihagi-row-buttons");
    if (st.canGoBack) {
      const back = row.createEl("button", { cls: "ihagi-back", attr: { "aria-label": "Back to the previous question", title: "Back to the previous question" } });
      setIcon(back, "arrow-left");
      back.createSpan({ text: "Back" });
      back.onclick = () => void s.back();
    }
    button(row, "Skip", false, () => void s.answer("SKIPPED"), "Written into the doc as [O]");
    const isStatic = s.file.mode === "static";
    if (!isStatic) button(row, "You decide", false, () => void s.answer("YOU_DECIDE"), "The AI picks; marked [A]");
    button(row, "Answer", true, () => {
      const typed = other?.value.trim();
      const ans = chosen ?? typed;
      if (!ans) return other?.focus();
      void s.answer(typed && !chosen ? typed : ans);
    });
    const meta = f.createDiv("ihagi-row ihagi-small ihagi-muted");
    meta.createSpan({ text: isStatic ? "Skip → [O] in the GDD" : "Skip → [O] · You decide → [A]" });
    const p = meta.createEl("a", { text: "Proceed to end", href: "#" });
    p.onclick = (e) => { e.preventDefault(); void s.answer("PROCEED"); };
  }

  private renderDrafts(root: HTMLElement, st: Extract<PanelState, { kind: "drafts" }>, s: Session) {
    const b = root.createDiv("ihagi-body");
    b.createSpan({ cls: "ihagi-kicker", text: `${st.doc} · drafted by AI` });
    withSwatches(b.createDiv({ cls: "ihagi-bubble" }), st.intro);
    b.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Only approved entries go in the doc." });
    const decision = new Map<string, "approved" | "dropped" | "waiting">();
    const fields = new Map<string, Record<string, string>>();
    const counter = b.createDiv("ihagi-counter ihagi-small");
    const cont = { el: null as HTMLButtonElement | null };
    const refresh = () => {
      const v = [...decision.values()];
      counter.setText(`${v.filter((x) => x === "approved").length} approved · ${v.filter((x) => x === "waiting").length} waiting · ${v.filter((x) => x === "dropped").length} dropped`);
      if (cont.el) cont.el.disabled = v.includes("waiting");
    };
    for (const e of st.entries) {
      decision.set(e.id, "waiting");
      fields.set(e.id, { ...e.fields });
      const card = b.createDiv("ihagi-draft");
      const body = card.createDiv();
      const renderBody = (editing: boolean) => {
        body.empty();
        for (const col of st.columns) {
          const line = body.createDiv("ihagi-draft-line");
          line.createSpan({ cls: "ihagi-muted ihagi-small", text: col });
          if (editing) {
            const inp = line.createEl("input", { value: fields.get(e.id)![col] ?? "", attr: { "aria-label": col } });
            inp.oninput = () => (fields.get(e.id)![col] = inp.value);
          } else withSwatches(line.createSpan(), fields.get(e.id)![col] ?? "");
        }
      };
      renderBody(false);
      const actions = card.createDiv("ihagi-row-buttons");
      const ap = button(actions, "Approve", false, () => { decision.set(e.id, "approved"); card.removeClass("dropped"); card.addClass("approved"); renderBody(false); refresh(); });
      button(actions, "Edit", false, () => { renderBody(true); });
      button(actions, "Drop", false, () => { decision.set(e.id, "dropped"); card.removeClass("approved"); card.addClass("dropped"); refresh(); });
      ap.addClass("ihagi-ok");
    }
    const f = root.createDiv("ihagi-footer");
    button(f, "Approve all", false, () => {
      for (const k of decision.keys()) if (decision.get(k) === "waiting") decision.set(k, "approved");
      b.querySelectorAll(".ihagi-draft:not(.dropped)").forEach((c) => c.addClass("approved"));
      refresh();
    });
    cont.el = button(f, "Continue", true, () => {
      const approved = st.entries.filter((e) => decision.get(e.id) === "approved").map((e) => ({ id: e.id, fields: fields.get(e.id)! }));
      const dropped = st.entries.filter((e) => decision.get(e.id) === "dropped").map((e) => e.id);
      void s.draftsDone(approved, dropped);
    });
    refresh();
  }

  private renderGddReady(root: HTMLElement, st: Extract<PanelState, { kind: "gddReady" }>, s: Session) {
    const b = root.createDiv("ihagi-body");
    b.createSpan({ cls: "ihagi-kicker", text: "Interview finished" });
    b.createEl("h3", { text: "Your GDD is ready" });
    if (st.checks.length) {
      b.createEl("h4", { text: "Gap check" });
      const ul = b.createEl("ul", { cls: "ihagi-checks" });
      for (const c of st.checks) ul.createEl("li", { text: c });
    }
    const tags = b.createDiv("ihagi-callout");
    tags.createDiv({ text: `[O] ${st.skipped.length} skipped${st.skipped.length ? ": " + st.skipped.join("; ") : ""}` });
    tags.createDiv({ text: `[A] ${st.picks.length} AI pick${st.picks.length === 1 ? "" : "s"}${st.picks.length ? ": " + st.picks.join("; ") : ""}` });
    if (st.issues.length) {
      const box = b.createDiv({ cls: "ihagi-callout warn" });
      box.createEl("b", { text: "Doesn't match docs you already have" });
      for (const m of st.issues) box.createDiv({ text: m });
    }
    b.createEl("h4", { text: st.change.before ? "Changes" : "Preview" });
    if (st.change.before) renderDiff(b, st.change);
    else {
      const prev = b.createDiv("ihagi-preview markdown-rendered");
      void MarkdownRenderer.render(this.app, st.change.after, prev, `${s.project.folder}/GDD.md`, this);
    }
    const f = root.createDiv("ihagi-footer");
    if (s.file.mode === "static") {
      // No AI to rewrite it: save, then edit GDD.md directly.
      b.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Save it, then edit GDD.md like any note. Skipped questions are listed at the end." });
    } else {
      const note = field(b, "Want something changed? (optional)", "textarea") as HTMLTextAreaElement;
      note.rows = 2;
      button(f, "Keep refining", false, () => void s.refineGdd(note.value.trim()));
    }
    button(f, "Save GDD", true, () => void s.saveGdd());
  }

  private renderJob(root: HTMLElement, j: JobScreen) {
    const h = root.createDiv("ihagi-header");
    const bt = h.createDiv("ihagi-row ihagi-left");
    homeButton(bt, () => this.showHome(), "Back to home");
    bt.createSpan({ cls: "ihagi-kicker", text: j.title });
    const b = root.createDiv("ihagi-body");
    if (j.kind === "working") {
      b.addClass("ihagi-center");
      b.createDiv("ihagi-spinner");
      b.createEl("p", { cls: "ihagi-muted", text: j.label });
      return;
    }
    if (j.kind === "error") {
      b.createDiv({ cls: "ihagi-callout warn", text: j.message });
      if (j.retry) button(root.createDiv("ihagi-footer"), "Retry", true, j.retry);
      return;
    }
    if (j.kind === "done") {
      const m = b.createDiv("markdown-rendered");
      void MarkdownRenderer.render(this.app, j.text, m, "", this);
      const f = root.createDiv("ihagi-footer");
      for (const a of j.actions) button(f, a.label, !!a.primary, a.run);
      return;
    }
    b.createEl("p", { cls: "ihagi-small", text: j.intro });
    if (j.issues.length) {
      const box = b.createDiv({ cls: "ihagi-callout warn" });
      box.createEl("b", { text: "Both sides don't match" });
      for (const m of j.issues) box.createDiv({ text: m });
    }
    const apply = new Set(j.changes.map((c) => c.path));
    for (const c of j.changes) {
      const det = b.createEl("details", { cls: "ihagi-change" });
      const sum = det.createEl("summary");
      const lab = sum.createEl("label", { cls: "ihagi-check", attr: { title: "Apply this change" } });
      const cb = lab.createEl("input", { type: "checkbox" });
      cb.checked = true;
      cb.onclick = (e) => e.stopPropagation();
      cb.onchange = () => { cb.checked ? apply.add(c.path) : apply.delete(c.path); go.setText(`${j.applyLabel} (${apply.size} of ${j.changes.length})`); };
      const txt = lab.createSpan();
      txt.createEl("b", { text: c.path });
      txt.createSpan({ cls: "ihagi-muted ihagi-small", text: ` · ${c.before ? c.summary : "new doc"}` });
      if (c.removed) det.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Its text is in the merged doc above, so nothing is lost." });
      else if (c.before) renderDiff(det, c);
      else {
        const prev = det.createDiv("ihagi-preview markdown-rendered");
        void MarkdownRenderer.render(this.app, c.after, prev, "", this);
      }
    }
    b.querySelector<HTMLDetailsElement>("details")?.setAttr("open", "");
    const f = root.createDiv("ihagi-footer");
    button(f, "Cancel", false, () => this.showHome());
    const go = button(f, `${j.applyLabel} (${apply.size} of ${j.changes.length})`, true, () => void j.onApply([...apply]));
  }

  private renderPreview(root: HTMLElement, st: Extract<PanelState, { kind: "preview" }>, s: Session) {
    const b = root.createDiv("ihagi-body");
    b.createSpan({ cls: "ihagi-kicker", text: s.file.kind === "update" ? "Update idea" : s.file.kind === "deepen" ? `Deepen · ${s.file.target}` : "Review changes" });
    if (st.request) b.createDiv({ cls: "ihagi-bubble me", text: st.request });
    if (st.changes.length === 0) {
      b.createEl("p", { text: "Nothing would change." });
      const f = root.createDiv("ihagi-footer");
      button(f, "Continue", true, () => void s.applyChanges([]));
      return;
    }
    b.createEl("p", { cls: "ihagi-small", text: `This changes ${st.changes.length} doc${st.changes.length === 1 ? "" : "s"}. Nothing is written until you apply.` });
    if (st.issues.length) {
      const box = b.createDiv({ cls: "ihagi-callout warn" });
      box.createEl("b", { text: "Both sides still don't match" });
      for (const m of st.issues) box.createDiv({ text: m });
      const fix = box.createEl("button", { text: "Ask the AI to fix" });
      fix.onclick = () => void s.askFix();
    }
    const apply = new Set(st.changes.map((c) => c.path));
    for (const c of st.changes) {
      const det = b.createEl("details", { cls: "ihagi-change" });
      const sum = det.createEl("summary");
      const lab = sum.createEl("label", { cls: "ihagi-check", attr: { title: "Apply this change" } });
      const cb = lab.createEl("input", { type: "checkbox" });
      cb.checked = true;
      cb.onclick = (e) => e.stopPropagation();
      cb.onchange = () => { cb.checked ? apply.add(c.path) : apply.delete(c.path); updateBtn(); };
      const txt = lab.createSpan();
      txt.createEl("b", { text: c.path });
      txt.createSpan({ cls: "ihagi-muted ihagi-small", text: ` · ${c.before ? c.summary : "new doc"}` });
      renderDiff(det, c);
    }
    b.querySelector<HTMLDetailsElement>("details")?.setAttr("open", "");
    b.createEl("p", { cls: "ihagi-muted ihagi-small", text: s.file.kind === "update" ? "Applied changes are logged in UPDATES.md." : "" });
    const f = root.createDiv("ihagi-footer");
    button(f, "Cancel", false, () => void s.applyChanges([]));
    const go = button(f, "", true, () => void s.applyChanges([...apply]));
    const updateBtn = () => go.setText(`Apply ${apply.size} of ${st.changes.length}`);
    updateBtn();
  }

  private renderMessage(root: HTMLElement, text: string, s: Session) {
    const b = root.createDiv("ihagi-body");
    const m = b.createDiv("ihagi-bubble markdown-rendered");
    void MarkdownRenderer.render(this.app, text, m, s.project.folder, this);
    const ta = field(b, "Reply", "textarea") as HTMLTextAreaElement;
    ta.rows = 3;
    const f = root.createDiv("ihagi-footer");
    button(f, "Send", true, () => ta.value.trim() ? void s.reply(ta.value.trim()) : ta.focus());
  }

  private renderFinished(root: HTMLElement, text: string) {
    const b = root.createDiv("ihagi-body");
    b.createSpan({ cls: "ihagi-kicker", text: "Done" });
    const m = b.createDiv("markdown-rendered");
    void MarkdownRenderer.render(this.app, text, m, this.session?.project.folder ?? "", this);
    this.onStatus("");
    const f = root.createDiv("ihagi-footer");
    const s = this.session;
    if (s && this.afterFinish) {
      void this.afterFinish(s).then((extra) => {
        for (const a of extra) f.prepend(button(createDiv(), a.label, !!a.primary, a.run));
      });
    }
    button(f, "Back to home", true, () => this.showHome());
  }
}

// ---------------------------------------------------------------- helpers

function button(parent: HTMLElement, text: string, primary: boolean, onClick: () => unknown, title?: string): HTMLButtonElement {
  const b = parent.createEl("button", { text, cls: primary ? "mod-cta" : "" });
  if (title) b.setAttr("title", title);
  b.onclick = onClick;
  return b;
}

function homeButton(parent: HTMLElement, onClick: () => void, label: string) {
  const b = parent.createEl("button", { cls: "clickable-icon ihagi-home", attr: { "aria-label": label } });
  setIcon(b, "home");
  b.onclick = onClick;
}

/** Put an icon before a button's text. */
function iconLabel(b: HTMLButtonElement, icon: string) {
  const span = createSpan({ cls: "ihagi-btn-icon" });
  setIcon(span, icon);
  b.prepend(span);
}

let fieldId = 0;
function field(parent: HTMLElement, label: string, tag: "input" | "textarea"): HTMLInputElement | HTMLTextAreaElement {
  const wrap = parent.createDiv("ihagi-field");
  const id = `ihagi-f${++fieldId}`;
  wrap.createEl("label", { text: label, attr: { for: id } });
  return tag === "input" ? wrap.createEl("input", { attr: { id } }) : wrap.createEl("textarea", { attr: { id } });
}

function renderDiff(parent: HTMLElement, c: DocChange) {
  const box = parent.createDiv({ cls: "ihagi-diff", attr: { role: "region", "aria-label": `Changes to ${c.path}` } });
  for (const l of compactDiff(lineDiff(c.before, c.after))) {
    if (l.type === "gap") { box.createDiv({ cls: "gap", text: `… ${l.count} unchanged line${l.count === 1 ? "" : "s"}` }); continue; }
    const row = box.createDiv({ cls: l.type });
    row.createSpan({ cls: "sign", text: l.type === "add" ? "+" : l.type === "del" ? "−" : " " });
    row.createSpan({ text: l.text || " " });
  }
}

/** Drops "· min 4" from a question count, for sessions saved before it was removed. */
function cleanDetail(d?: string): string | undefined {
  return d?.replace(/\s*[·•,-]?\s*min(imum)?\s*\d+\s*$/i, "").trim() || undefined;
}

function statusText(t: Tracker | undefined, st: PanelState): string {
  if (st.kind === "finished") return "";
  if (!t) return "Game idea";
  const detail = cleanDetail(t.detail);
  return `${t.current}${detail ? " · " + detail.replace(/^Question /, "Q") : ""}`;
}

/**
 * Sets text, showing a small colour square before every hex colour code (#1E2A44 or #FA0),
 * so palette questions and answers show the actual colours.
 */
export function withSwatches<T extends HTMLElement>(el: T, text: string): T {
  const re = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) el.appendText(text.slice(last, i));
    const code = el.createSpan({ cls: "ihagi-hex" });
    code.createSpan({ cls: "ihagi-swatch", attr: { "aria-hidden": "true" } }).style.backgroundColor = m[0];
    code.appendText(m[0]);
    last = i + m[0].length;
  }
  if (last < text.length) el.appendText(text.slice(last));
  return el;
}
