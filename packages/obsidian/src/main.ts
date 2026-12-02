import { Editor, MarkdownFileInfo, MarkdownView, Menu, Notice, Platform, Plugin, TFile, normalizePath, setIcon, TFolder } from "obsidian";
import {
  AUTH_ACTION, AuthError, GameProject, IMAGE_EXT, Session, authorizeUrl, createPkce, exchangeCode, extractableSections, freshSession, interviewMode,
  ProError, findBlocks, makeProvider, parseFrontmatter, parseProUsage, proBillingLink, proFetchUsage, proStartRun, pendingExpired, providerPreset, providerProblem, readRedirect, redirectUrl, signOutRemote,
  type AuthSession, type DocChange, type ProPlanInfo, type ExtractPlan, type OAuthProvider, type PromptOptions, type SessionKind,
} from "@ihagi/core";
import { ensureGallery, removeCover, setCoverFromData, setCoverLink } from "./cover";
import { obsidianHttp, ObsidianStorage } from "./platform";
import { hideExtractMarkers } from "./markers";
import { migrateSettings, type PluginSettings } from "./settings";

/** obsidian://i-have-a-game-idea-pro: the site's "Back to Obsidian" link after paying or managing Pro */
const PRO_RETURN_ACTION = "i-have-a-game-idea-pro";
import { InterviewView, VIEW_TYPE, type HomeActions, type HomeGame } from "./ui/InterviewView";
import { confirm, CoverModal, extOf, pick, showIssues } from "./ui/modals";
import { SettingsTab } from "./ui/SettingsTab";

const NOT_DOCS = new Set(["BRAINDUMP.md", "UPDATES.md"]);

export default class IHaveAGameIdeaPlugin extends Plugin {
  settings!: PluginSettings;
  private storage!: ObsidianStorage;
  private statusEl!: HTMLElement;
  private settingsTab!: SettingsTab;

  async onload() {
    await this.loadSettings();
    this.storage = new ObsidianStorage(this.app);

    this.registerView(VIEW_TYPE, (leaf) => {
      const v = new InterviewView(leaf);
      v.onStatus = (t) => this.setStatus(t);
      v.home = this.homeActions();
      v.afterFinish = (s) => this.afterFinish(s);
      v.keyProblem = () => this.keyProblem();
      v.staticMode = () => this.mode() === "static";
      v.openSettings = () => this.openSettings();
      return v;
    });
    this.settingsTab = new SettingsTab(this.app, this);
    this.addSettingTab(this.settingsTab);
    // Hide the <!-- ihagi:extract --> marker lines in Live Preview
    this.registerEditorExtension(hideExtractMarkers);
    // Pro sign-in comes back here from the browser: obsidian://i-have-a-game-idea-auth?code=...
    this.registerObsidianProtocolHandler(AUTH_ACTION, (params) => void this.finishSignIn(params));
    // Back from Stripe (the site's "You're Pro" page links here): refresh the plan and meters.
    this.registerObsidianProtocolHandler(PRO_RETURN_ACTION, () => void this.backFromBilling());
    this.addRibbonIcon("gamepad-2", "I Have a Game Idea", () => void this.showHome());
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("ihagi-status", "mod-clickable");
    this.statusEl.onClickEvent(() => void this.openView());

    // Obsidian shows these as "I Have a Game Idea: <name>".
    this.addCommand({ id: "open-home", name: "Open home", callback: () => void this.showHome() });
    this.addCommand({ id: "new-idea", name: "New idea", callback: () => void this.newIdea() });
    this.addCommand({
      id: "new-idea-from-note", name: "New idea from note",
      checkCallback: (checking: boolean) => {
        const f = this.app.workspace.getActiveFile();
        if (!f || f.extension !== "md") return false;
        if (!checking) void this.newIdeaFromNote(f);
        return true;
      },
    });
    this.addCommand({ id: "resume", name: "Resume", callback: () => void this.resume() });
    this.addCommand({
      id: "extract-section", name: "Extract section",
      editorCheckCallback: (checking: boolean, editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
        const at = this.docAt(ctx.file);
        if (!at) return false;
        if (!checking) void this.extract(at.project, at.rel, editor.getCursor().line);
        return true;
      },
    });
    this.addCommand({
      id: "merge-back", name: "Merge this doc back into its parent",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        const at = this.docAt(file);
        if (!at || at.rel === "GDD.md" || NOT_DOCS.has(at.rel) || !this.isExtracted(file)) return false;
        if (!checking) void this.merge(at.project, at.rel);
        return true;
      },
    });
    this.addCommand({
      id: "deepen-doc", name: "Deepen doc",
      checkCallback: (checking: boolean) => {
        const at = this.docAt(this.app.workspace.getActiveFile());
        if (!at || at.rel === "GDD.md" || NOT_DOCS.has(at.rel)) return false;
        if (!checking) void this.deepen(at.project, at.rel);
        return true;
      },
    });
    this.addCommand({ id: "update-idea", name: "Update idea", callback: () => void this.updateIdea() });
    this.addCommand({ id: "regenerate-gdd", name: "Regenerate GDD", callback: () => void this.regenerate() });
    this.addCommand({ id: "check-relationships", name: "Check relationships", callback: () => void this.checkRelationships() });
    this.addCommand({ id: "set-cover-art", name: "Set cover art", callback: () => void this.setCoverArt() });
    this.addCommand({ id: "open-games-gallery", name: "Open games gallery", callback: () => void this.openGallery() });

    // Right-click inside a game doc: extract the section under the cursor, or deepen the doc.
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
        const at = this.docAt(ctx.file);
        if (!at || NOT_DOCS.has(at.rel)) return;
        const line = editor.getCursor().line;
        const section = extractableSections(editor.getValue()).filter((s) => s.start <= line && line < s.end).pop();
        if (section) menu.addItem((i) => i.setTitle(`Extract “${section.title}”`).setIcon("scissors").onClick(() => void this.extract(at.project, at.rel, line)));
        // On a summary block: put that doc's full text back here.
        const block = findBlocks(editor.getValue()).find((b) => b.start <= line && line < b.end);
        if (block) menu.addItem((i) => i.setTitle(`Merge “${block.src.split("/").pop()!.replace(/\.md$/i, "")}” back in here`).setIcon("merge").onClick(() => void this.merge(at.project, block.src)));
        if (at.rel !== "GDD.md") menu.addItem((i) => i.setTitle("Deepen this doc").setIcon("layers").onClick(() => void this.deepen(at.project, at.rel)));
        if (at.rel !== "GDD.md" && this.isExtracted(ctx.file)) menu.addItem((i) => i.setTitle("Merge this doc back into its parent").setIcon("merge").onClick(() => void this.merge(at.project, at.rel)));
      }),
    );
  }

  // ---------------------------------------------------------------- Pro sign-in

  /**
   * Starts sign-in: opens Google or GitHub in the browser. (Email-link sign-in exists in the core
   * but isn't offered: it needs a real email service connected to Supabase first.)
   */
  async startSignIn(method: OAuthProvider): Promise<boolean> {
    const { verifier, challenge } = await createPkce();
    // The vault's ID (not its name, which may have spaces) brings the browser back to this vault.
    const back = redirectUrl((this.app as unknown as { appId?: string }).appId);
    // Saved, not just kept in memory: on mobile, Obsidian may be closed while the browser is open.
    this.settings.pendingSignIn = { verifier, method, startedAt: Date.now() };
    await this.saveSettings();
    window.open(authorizeUrl(method, challenge, back));
    return true;
  }

  async cancelSignIn() {
    this.settings.pendingSignIn = null;
    await this.saveSettings();
    this.refreshSettingsTab();
  }

  private async finishSignIn(params: Record<string, string | undefined>) {
    const pending = this.settings.pendingSignIn;
    if (!pending || pendingExpired(pending)) {
      this.settings.pendingSignIn = null;
      await this.saveSettings();
      return void new Notice("That sign-in link has expired or was started in another vault. Start again from Settings → I Have a Game Idea.", 10000);
    }
    const result = readRedirect(params);
    if ("error" in result) {
      new Notice(result.error, 10000);
    } else {
      try {
        this.settings.proAuth = await exchangeCode(obsidianHttp, result.code, pending.verifier);
        const who = this.settings.proAuth.user;
        new Notice(`Signed in as ${who.email || who.name}.`);
        await this.refreshProUsage();
      } catch (e) {
        new Notice((e as Error).message, 10000);
      }
    }
    this.settings.pendingSignIn = null;
    await this.saveSettings();
    this.refreshSettingsTab();
  }

  /** Opens Stripe in the browser: the payment page for a plan, or subscription management. */
  async openBilling(what: { checkout: "monthly" | "yearly" } | { portal: true }): Promise<boolean> {
    const session = await this.proSession();
    if (!session) { new Notice("Sign in to Pro first."); return false; }
    try {
      window.open(await proBillingLink(obsidianHttp, session.accessToken, what));
      return true;
    } catch (e) {
      new Notice((e as Error).message, 8000);
      return false;
    }
  }

  private async backFromBilling() {
    await this.refreshProUsage();
    this.refreshSettingsTab();
    if (this.proActive) new Notice(`You're on Pro${this.proPlan?.plan ? ` (${this.proPlan.plan})` : ""}. Thanks!`);
  }

  async signOut() {
    const auth = this.settings.proAuth;
    this.settings.proAuth = null;
    this.settings.proUsage = null;
    this.proActive = null;
    this.proPlan = null;
    await this.saveSettings();
    if (auth) await signOutRemote(obsidianHttp, auth.accessToken);
    this.refreshSettingsTab();
    new Notice("Signed out.");
  }

  /** The signed-in session, refreshed if it's about to expire. Null when signed out or expired. */
  async proSession(): Promise<AuthSession | null> {
    const s = this.settings.proAuth;
    if (!s) return null;
    try {
      const fresh = await freshSession(obsidianHttp, s);
      if (fresh !== s) { this.settings.proAuth = fresh; await this.saveSettings(); }
      return fresh;
    } catch (e) {
      if (e instanceof AuthError && /expired/.test(e.message)) {
        this.settings.proAuth = null;
        await this.saveSettings();
        this.refreshSettingsTab();
      }
      new Notice((e as Error).message, 8000);
      return null;
    }
  }

  private refreshSettingsTab() {
    if (this.settingsTab.containerEl.isShown()) this.settingsTab.display();
  }

  async loadSettings() {
    this.settings = migrateSettings(await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
    // An open braindump screen re-checks the key straight away.
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as InterviewView).refreshForm?.();
  }

  /** Free: static interview (no key) or full AI interview (your key). Pro: full AI interview. */
  private mode(): "static" | "ai" {
    return interviewMode(this.settings);
  }

  /** Why the selected interview can't run right now, or null when it can. */
  private keyProblem(): string | null {
    if (this.settings.plan === "pro") return this.settings.proAuth ? null : "Sign in to Pro in the settings first, or switch to Free to use the static interview or your own API key.";
    if (this.mode() === "static") return null;
    const preset = providerPreset(this.settings.provider);
    if (preset.local && Platform.isMobile) return `${preset.label} runs on your computer, so it can't be used on mobile. Pick another AI provider in the settings, or switch to the static interview.`;
    return providerProblem(this.settings);
  }

  /** For features only the AI can do (Update idea, AI fixes). */
  private needsAI(feature: string): boolean {
    if (this.mode() === "static") {
      new Notice(`${feature} needs the full AI interview. In Settings → I Have a Game Idea, choose “Full AI interview” and add your API key.`);
      return false;
    }
    return this.ready();
  }

  private openSettings() {
    // Obsidian has no public API for opening a plugin's tab, so fall back to the Settings window.
    const setting = (this.app as unknown as { setting?: { open?(): void; openTabById?(id: string): void } }).setting;
    if (setting?.open) {
      setting.open();
      setting.openTabById?.(this.manifest.id);
    } else new Notice("Open Settings → I Have a Game Idea to add your API key.");
  }

  // ---------------------------------------------------------------- helpers

  private project(folder: string) {
    return new GameProject(this.storage, folder);
  }

  private get promptOpts(): PromptOptions {
    return { platform: "Obsidian", minQuestions: this.settings.minQuestions };
  }

  /** The interviewer for a session: the static question bank or the AI. */
  private provider(o: { mode: "static" | "ai"; kind: SessionKind; title: string; target?: string; docType?: string; task?: "interview" | "summary"; runId?: string }) {
    return makeProvider(obsidianHttp, this.settings, {
      mode: o.mode, task: o.task, kind: o.kind === "deepen" ? "deepen" : "new", title: o.title, target: o.target, docType: o.docType,
      pro: { getToken: async () => (await this.proSession())?.accessToken ?? null, runId: o.runId },
    });
  }

  /**
   * Pro only: asks the server to count a new interview or Deepen / Update idea run.
   * Returns its run id, or null (with a notice) when signed out, inactive or over the limit.
   * Resuming, Extract and Regenerate never call this, so they never count.
   */
  private async proRun(kind: SessionKind): Promise<string | null> {
    const session = await this.proSession();
    if (!session) {
      new Notice("Sign in to Pro in Settings → I Have a Game Idea first.");
      return null;
    }
    try {
      const { runId, usage } = await proStartRun(obsidianHttp, session.accessToken, kind === "new" ? "interview" : "ai_run");
      this.settings.proUsage = parseProUsage(usage);
      await this.saveSettings();
      return runId;
    } catch (e) {
      if (e instanceof ProError && e.usage) {
        this.settings.proUsage = parseProUsage(e.usage);
        await this.saveSettings();
      }
      new Notice((e as Error).message, 10000);
      return null;
    }
  }

  /** Why the last usage fetch failed, shown under the meters. Empty when it worked. */
  proUsageError = "";
  /** Whether the server says this account's Pro subscription is active (null until checked) */
  proActive: boolean | null = null;
  /** The subscription details from the server (null until checked) */
  proPlan: ProPlanInfo | null = null;

  /** Pro: fetch this month's usage for the settings meters. */
  async refreshProUsage(): Promise<boolean> {
    if (this.settings.plan !== "pro") return false;
    const session = await this.proSession();
    if (!session) return false;
    try {
      const { active, usage, plan } = await proFetchUsage(obsidianHttp, session.accessToken);
      this.settings.proUsage = parseProUsage(usage);
      this.proActive = active;
      this.proPlan = plan;
      this.proUsageError = "";
      await this.saveSettings();
    } catch (e) {
      this.proUsageError = (e as Error).message;
    }
    return true;
  }

  private isPro(mode: "static" | "ai") {
    return this.settings.plan === "pro" && mode === "ai";
  }

  private ready(): boolean {
    const problem = this.keyProblem();
    if (problem) new Notice(problem);
    return !problem;
  }

  private setStatus(text: string) {
    this.statusEl.empty();
    if (!text) return;
    setIcon(this.statusEl.createSpan({ cls: "ihagi-status-icon" }), "gamepad-2");
    this.statusEl.createSpan({ text });
  }

  private games(): string[] {
    const root = this.app.vault.getAbstractFileByPath(normalizePath(this.settings.projectsFolder));
    if (!(root instanceof TFolder)) return [];
    return root.children.filter((c): c is TFolder => c instanceof TFolder).map((c) => c.path);
  }

  /** The game folder a file is in. */
  private gameFor(file: TFile | null): string | null {
    if (!file) return null;
    const root = normalizePath(this.settings.projectsFolder);
    if (!file.path.startsWith(root + "/")) return null;
    const rest = file.path.slice(root.length + 1).split("/");
    return rest.length > 1 ? `${root}/${rest[0]}` : null;
  }

  private docAt(file: TFile | null): { project: GameProject; rel: string } | null {
    const game = this.gameFor(file);
    if (!game || !file || file.extension !== "md") return null;
    return { project: this.project(game), rel: file.path.slice(game.length + 1) };
  }

  private async chooseGame(placeholder: string): Promise<GameProject | null> {
    const current = this.gameFor(this.app.workspace.getActiveFile());
    if (current) return this.project(current);
    const games = this.games();
    if (!games.length) { new Notice(`No games in “${this.settings.projectsFolder}” yet. Start with New idea.`); return null; }
    const folder = games.length === 1 ? games[0] : await pick(this.app, games.map((g) => ({ label: g.split("/").pop()!, value: g })), placeholder);
    return folder ? this.project(folder) : null;
  }

  private async okToReplace(project: GameProject): Promise<boolean> {
    const existing = await project.loadSession();
    if (!existing || existing.finished) return true;
    return confirm(this.app, "Unfinished session", `${project.title} has an unfinished ${existing.kind === "new" ? "interview" : "session"}. Starting this replaces it (saved docs stay as they are).`, "Replace it");
  }

  private async openDoc(folder: string, rel: string) {
    const f = this.app.vault.getAbstractFileByPath(normalizePath(`${folder}/${rel}`));
    if (f instanceof TFile) await this.app.workspace.getLeaf(false).openFile(f);
    else new Notice(`${rel} doesn't exist yet.`);
  }

  // ---------------------------------------------------------------- view & home

  async openView(): Promise<InterviewView> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf.view as InterviewView;
  }

  async showHome() {
    (await this.openView()).showHome();
  }

  private homeActions(): HomeActions {
    return {
      newIdea: () => void this.newIdea(),
      openGallery: () => void this.openGallery(),
      games: async () => {
        const rows: HomeGame[] = [];
        for (const folder of this.games()) {
          const p = this.project(folder);
          const s = await p.loadSession();
          const docs = await p.readAll();
          rows.push({
            folder,
            title: p.title,
            coverSrc: this.resourceFor(await p.coverLink(docs)),
            hasGdd: docs.has("GDD.md"),
            docCount: [...docs.keys()].filter((k) => !NOT_DOCS.has(k)).length,
            unfinished: s && !s.finished ? (s.tracker ? `${s.tracker.current}${s.tracker.detail ? " · " + s.tracker.detail : ""}` : "In progress") : null,
            staleSummaries: docs.has("GDD.md") ? (await p.staleSummaries()).stale.length : 0,
          });
        }
        return rows;
      },
      resume: (f) => void this.resume(f),
      update: (f) => void this.updateIdea(this.project(f)),
      extract: (f) => void this.extract(this.project(f)),
      deepen: (f) => void this.deepen(this.project(f)),
      regenerate: (f) => void this.regenerate(this.project(f)),
      check: (f) => void this.checkRelationships(this.project(f)),
      cover: (f) => void this.setCoverArt(this.project(f)),
      openDoc: (f, rel) => void this.openDoc(f, rel),
    };
  }

  /** After Deepen or Update, offer to refresh summaries whose doc just changed. */
  private async afterFinish(s: Session) {
    if (s.file.kind === "new") return [{ label: "Open GDD", run: () => void this.openDoc(s.project.folder, "GDD.md") }];
    const { stale } = await s.project.staleSummaries();
    return stale.length ? [{ label: `Regenerate GDD (${stale.length} summar${stale.length === 1 ? "y" : "ies"})`, primary: true, run: () => void this.regenerate(s.project) }] : [];
  }

  // ---------------------------------------------------------------- new idea, resume, sessions

  private async newIdea(prefill?: { title: string; text: string }) {
    (await this.openView()).showForm({
      kind: "braindump",
      title: prefill?.title ?? "",
      text: prefill?.text ?? "",
      onUseNote: async () => {
        const files = this.app.vault.getMarkdownFiles().sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, 200);
        const path = await pick(this.app, files.map((f) => ({ label: f.basename, value: f.path, note: f.parent?.path })), "Pick the note with your braindump");
        const f = path ? this.app.vault.getAbstractFileByPath(path) : null;
        if (f instanceof TFile) void this.newIdeaFromNote(f);
      },
      onSubmit: (title, text, cover) => this.startNewGame(title, text, cover),
    });
  }

  private async newIdeaFromNote(f: TFile) {
    await this.newIdea({ title: f.basename, text: await this.app.vault.read(f) });
  }

  private async startNewGame(title: string, braindump: string, cover: File | null) {
    if (!this.ready()) return;
    const mode = this.mode();
    const runId = this.isPro(mode) ? await this.proRun("new") : undefined;
    if (runId === null) return;
    const base = normalizePath(this.settings.projectsFolder);
    const safe = title.replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || "Untitled game";
    let folder = `${base}/${safe}`;
    for (let n = 2; this.app.vault.getAbstractFileByPath(folder); n++) folder = `${base}/${safe} ${n}`;
    const project = this.project(folder);
    await project.write("BRAINDUMP.md", `# ${title} - Braindump\n\n${braindump.trim()}\n`);
    if (cover) await setCoverFromData(this.app, folder, project.title, await cover.arrayBuffer(), extOf(cover));
    await ensureGallery(this.app, this.settings.projectsFolder);
    const session = Session.fresh("new", project, this.provider({ mode, kind: "new", title: project.title, runId }), this.promptOpts, { mode, runId });
    (await this.openView()).attach(session);
    await session.start(`Working title: ${title}\n\nBraindump:\n${braindump.trim()}`);
  }

  private async resume(given?: string) {
    let folder = given;
    if (!folder) {
      const open: { label: string; value: string; note?: string }[] = [];
      for (const g of this.games()) {
        const s = await this.project(g).loadSession();
        if (s && !s.finished) open.push({ label: g.split("/").pop()!, value: g, note: s.tracker?.current ?? s.kind });
      }
      if (!open.length) return void new Notice("Nothing to resume.");
      const current = this.gameFor(this.app.workspace.getActiveFile());
      folder = open.find((o) => o.value === current)?.value ?? (open.length === 1 ? open[0].value : (await pick(this.app, open, "Resume which game?")) ?? undefined);
      if (!folder) return;
    }
    const project = this.project(folder);
    const file = await project.loadSession();
    if (!file || file.finished) return void new Notice(`${project.title} has nothing to resume.`);
    // A session keeps the interview it started with.
    const mode = file.mode ?? "ai";
    if (mode === "ai" && !this.ready()) return;
    // Pro: a session started on Pro keeps its run (free to resume). One started elsewhere gets counted now.
    if (this.isPro(mode) && !file.runId) {
      const runId = await this.proRun(file.kind);
      if (!runId) return;
      file.runId = runId;
    }
    const session = new Session(file, project, this.provider({ mode, kind: file.kind, title: project.title, target: file.target, docType: file.docType, runId: file.runId }), this.promptOpts);
    (await this.openView()).attach(session);
    await session.resume();
  }

  private async startSession(kind: SessionKind, project: GameProject, task: string, extra: { target?: string; request?: string; docType?: string }) {
    if (kind === "update" ? !this.needsAI("Update idea") : !this.ready()) return;
    if (!(await this.okToReplace(project))) return;
    const mode = this.mode();
    const runId = this.isPro(mode) ? await this.proRun(kind) : undefined;
    if (runId === null) return;
    const docs = await project.readAll();
    const dump = [...docs].filter(([p]) => p !== "UPDATES.md").map(([p, md]) => `=== ${p} ===\n${md}`).join("\n\n");
    const session = Session.fresh(kind, project, this.provider({ mode, kind, title: project.title, ...extra, runId }), this.promptOpts, { ...extra, mode, runId });
    (await this.openView()).attach(session);
    await session.start(`Game: ${project.title}\n\n${task}\n\nCurrent docs in the game folder:\n\n${dump || "(none yet)"}`);
  }

  private async updateIdea(given?: GameProject) {
    if (!this.needsAI("Update idea")) return;
    const project = given ?? (await this.chooseGame("Update which game?"));
    if (!project) return;
    (await this.openView()).showForm({
      kind: "update",
      game: project.title,
      onSubmit: (text) => void this.startSession("update", project, `The developer's update:\n${text}`, { request: text }),
    });
  }

  /** Optional deeper interview on an extracted doc. */
  private async deepen(given?: GameProject, rel?: string) {
    const project = given ?? (await this.chooseGame("Deepen a doc in which game?"));
    if (!project) return;
    const docs = await project.readAll();
    if (!rel) {
      const extracted = [...docs].filter(([p, md]) => !NOT_DOCS.has(p) && p !== "GDD.md" && parseFrontmatter(md).data["extracted-from"]);
      if (!extracted.length) return void new Notice("Extract a section first, then you can deepen it.");
      rel = (await pick(this.app, extracted.map(([p, md]) => ({ label: p, value: p, note: String(parseFrontmatter(md).data.type ?? "") })), "Deepen which doc?")) ?? undefined;
      if (!rel) return;
    }
    const md = docs.get(rel);
    if (md === undefined) return void new Notice(`${rel} doesn't exist.`);
    const docType = String(parseFrontmatter(md).data.type ?? "doc");
    await this.startSession("deepen", project, `Doc to deepen: ${rel}`, { target: rel, docType });
  }

  // ---------------------------------------------------------------- extract & regenerate (jobs)

  private async extract(given?: GameProject, rel?: string, line?: number) {
    const project = given ?? (await this.chooseGame("Extract from which game?"));
    if (!project || !this.ready()) return;
    let plan: ExtractPlan;
    try {
      if (rel !== undefined && line !== undefined) plan = await project.planExtract(rel, { line });
      else {
        const docs = await project.readAll();
        const candidates = [...docs].filter(([p, md]) => !NOT_DOCS.has(p) && extractableSections(md).length);
        if (!candidates.length) return void new Notice("There's nothing to extract yet. Finish the interview first.");
        rel = candidates.length === 1 ? candidates[0][0] : (await pick(this.app, candidates.map(([p]) => ({ label: p, value: p })), "Extract from which doc?")) ?? undefined;
        if (!rel) return;
        const sections = extractableSections(docs.get(rel)!);
        const heading = await pick(this.app, sections.map((s) => ({ label: `${"  ".repeat(Math.max(0, s.level - 2))}${s.title}`, value: s.title, note: s.path.slice(1).join(" › ") })), "Extract which section?");
        if (!heading) return;
        plan = await project.planExtract(rel, { heading });
      }
    } catch (e) {
      return void new Notice((e as Error).message);
    }
    const view = await this.openView();
    const title = `Extract · ${plan.childTitle}`;
    const run = async () => {
      view.showJob({ kind: "working", title, label: "Writing a summary…" });
      let changes: DocChange[];
      try {
        changes = await project.prepareExtract(plan, this.provider({ mode: this.mode(), kind: "new", title: project.title, task: "summary" }), "Obsidian");
      } catch (e) {
        return view.showJob({ kind: "error", title, message: (e as Error).message, retry: () => void run() });
      }
      const issues = (await project.issuesAfter(changes)).map((i) => i.message);
      view.showJob({
        kind: "preview", title, issues, changes, applyLabel: "Extract",
        intro: `“${plan.section.title}” moves word for word to ${plan.childPath}. In ${plan.parentPath}, its place keeps the summary below and a link. From now on you edit it in ${plan.childPath}.`,
        onApply: async (paths) => {
          if (!paths.includes(plan.parentPath) || !paths.includes(plan.childPath)) return void new Notice(`Keep both ${plan.parentPath} and ${plan.childPath} ticked: extracting needs both.`);
          await project.apply(changes.filter((c) => paths.includes(c.path)));
          view.showJob({
            kind: "done", title,
            text: `**Extracted to \`${plan.childPath}\`.** ${plan.parentPath} now shows a summary and a link.\n\nWant a more detailed doc? **Deepen** runs a short interview to fill it out.`,
            actions: [
              { label: "Open it", run: () => void this.openDoc(project.folder, plan.childPath) },
              { label: "Deepen it", primary: true, run: () => void this.deepen(project, plan.childPath) },
              { label: "Home", run: () => view.showHome() },
            ],
          });
        },
      });
    };
    await run();
  }

  /** An extracted doc says where it came from in its frontmatter. */
  private isExtracted(file: TFile | null | undefined): boolean {
    return !!(file && this.app.metadataCache.getFileCache(file)?.frontmatter?.["extracted-from"]);
  }

  /** Undo an extract: the doc's text goes back in place of its summary, and the doc goes to the trash. */
  private async merge(project: GameProject, rel: string) {
    const view = await this.openView();
    const name = rel.split("/").pop()!.replace(/\.md$/i, "");
    const title = `Merge · ${name}`;
    view.showJob({ kind: "working", title, label: "Preparing the preview…" });
    let plan: { parentPath: string; changes: DocChange[] };
    try {
      plan = await project.prepareMerge(rel);
    } catch (e) {
      return view.showJob({ kind: "error", title, message: (e as Error).message });
    }
    const { parentPath, changes } = plan;
    const issues = (await project.issuesAfter(changes.filter((c) => !c.removed))).map((i) => i.message);
    view.showJob({
      kind: "preview", title, issues, changes, applyLabel: "Merge",
      intro: `${rel} goes back into ${parentPath} word for word, in place of its summary, and moves to your trash. Links to it become plain text.`,
      onApply: async (paths) => {
        if (!paths.includes(parentPath) || !paths.includes(rel)) return void new Notice(`Keep both ${parentPath} and ${rel} ticked: merging needs both.`);
        await project.apply(changes.filter((c) => paths.includes(c.path)));
        view.showJob({
          kind: "done", title,
          text: `**Merged into \`${parentPath}\`.** ${rel} is in your trash if you need it back.`,
          actions: [
            { label: "Open it", primary: true, run: () => void this.openDoc(project.folder, parentPath) },
            { label: "Home", run: () => view.showHome() },
          ],
        });
      },
    });
  }

  private async regenerate(given?: GameProject) {
    const project = given ?? (await this.chooseGame("Regenerate the GDD for which game?"));
    if (!project) return;
    const { stale, missing } = await project.staleSummaries();
    if (!stale.length) {
      return void new Notice(missing.length ? `Summaries are up to date, but ${missing.map((m) => m.child).join(", ")} can't be found.` : "Every summary is up to date.");
    }
    if (!this.ready()) return;
    const view = await this.openView();
    const title = "Regenerate GDD";
    const run = async () => {
      view.showJob({ kind: "working", title, label: `Rewriting ${stale.length} summar${stale.length === 1 ? "y" : "ies"}…` });
      let result: { changes: DocChange[]; missing: { parent: string; child: string }[] };
      try {
        result = await project.prepareRegenerate(this.provider({ mode: this.mode(), kind: "new", title: project.title, task: "summary" }), "Obsidian");
      } catch (e) {
        return view.showJob({ kind: "error", title, message: (e as Error).message, retry: () => void run() });
      }
      const missingNote = result.missing.length ? ` Can't find: ${result.missing.map((m) => m.child).join(", ")} (its summary was left as is).` : "";
      view.showJob({
        kind: "preview", title, changes: result.changes, issues: [], applyLabel: "Apply",
        intro: `Summaries whose doc changed since they were written. Nothing else in your docs changes.${missingNote}`,
        onApply: async (paths) => {
          await project.apply(result.changes.filter((c) => paths.includes(c.path)));
          view.showJob({ kind: "done", title, text: "**Summaries updated.**", actions: [{ label: "Open GDD", primary: true, run: () => void this.openDoc(project.folder, "GDD.md") }, { label: "Home", run: () => view.showHome() }] });
        },
      });
    };
    await run();
  }

  // ---------------------------------------------------------------- checks, cover art, gallery

  private async checkRelationships(given?: GameProject) {
    const project = given ?? (await this.chooseGame("Check which game?"));
    if (!project) return;
    const issues = await project.allIssues();
    if (!issues.length) return void new Notice(`${project.title}: every relationship, leader, base and holder matches on both sides.`);
    if (!(await showIssues(this.app, project.title, issues.map((i) => i.message), this.mode() === "ai"))) return;
    const request = `Fix these mismatches so both sides agree:\n${issues.map((i) => `- ${i.message} (docs: ${i.docs.join(", ")})`).join("\n")}`;
    await this.startSession("update", project, `The developer's update:\n${request}`, { request });
  }

  private async setCoverArt(given?: GameProject) {
    const project = given ?? (await this.chooseGame("Set cover art for which game?"));
    if (!project) return;
    const { folder, title } = project;
    new CoverModal(this.app, {
      title,
      currentSrc: this.resourceFor(await project.coverLink()),
      upload: async (f) => {
        await setCoverFromData(this.app, folder, title, await f.arrayBuffer(), extOf(f));
        await ensureGallery(this.app, this.settings.projectsFolder);
        new Notice(`Cover set for ${title}.`);
      },
      pickFromVault: async () => {
        const images = this.app.vault.getFiles().filter((f) => IMAGE_EXT.includes(f.extension.toLowerCase()));
        if (!images.length) return void new Notice("No images in this vault yet. Use Upload image instead.");
        const path = await pick(this.app, images.map((f) => ({ label: f.name, value: f.path, note: f.parent?.path })), "Pick the cover image");
        const img = path ? this.app.vault.getAbstractFileByPath(path) : null;
        if (!(img instanceof TFile)) return;
        if (await project.read("GDD.md")) await setCoverLink(this.app, folder, title, `[[${img.path}]]`);
        else await setCoverFromData(this.app, folder, title, await this.app.vault.readBinary(img), img.extension);
        await ensureGallery(this.app, this.settings.projectsFolder);
        new Notice(`Cover set for ${title}.`);
      },
      remove: async () => { await removeCover(this.app, folder, title); new Notice(`Cover removed from ${title}.`); },
    }).open();
  }

  /** "[[path]]" or a URL -> something an <img> can show. */
  private resourceFor(link: string | null): string | null {
    if (!link) return null;
    if (/^https?:\/\//.test(link)) return link;
    const path = link.replace(/^\[\[|\]\]$/g, "").split("|")[0];
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? this.app.vault.getResourcePath(f) : null;
  }

  private async openGallery() {
    const file = await ensureGallery(this.app, this.settings.projectsFolder);
    await this.app.workspace.getLeaf(false).openFile(file);
  }
}
