import { summarizeWithAI } from "../ai/summarize";
import type { AIProvider } from "../ai/types";
import { buildExtract, planExtract, summaryRequestFor, type ExtractPlan } from "../doc/extract";
import { regenerate, staleBlocks, type StaleBlock } from "../doc/regenerate";
import { findSection, sectionAtLine } from "../doc/tree";
import { checkConsistency, issuesTouching, type Issue } from "../linking/consistency";
import { parseFrontmatter, setCoverEmbed, setProps } from "../linking/frontmatter";
import { prepareDocs, type DocSet } from "../linking/linker";
import type { Storage } from "./storage";
import type { DocChange, SessionFile } from "./types";

export const IMAGE_EXT = ["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"];
const SESSION = ".ihagi/session.json";
const NO_LINKS = new Set(["BRAINDUMP.md", "UPDATES.md"]);

/** One game: a folder like "Games/Starfall" holding GDD.md and any extracted docs. */
export class GameProject {
  constructor(private storage: Storage, public folder: string) {}

  get title(): string {
    return this.folder.split("/").pop() ?? this.folder;
  }

  private abs(rel: string): string {
    return `${this.folder}/${rel.replace(/^\.?\/+/, "")}`;
  }

  /** Every markdown doc in the game, keyed by path relative to the game folder. */
  async readAll(): Promise<DocSet> {
    const out: DocSet = new Map();
    for (const p of await this.storage.listMarkdown(this.folder)) {
      const md = await this.storage.read(p);
      if (md !== null) out.set(p.slice(this.folder.length + 1), md);
    }
    return out;
  }

  read(rel: string) { return this.storage.read(this.abs(rel)); }
  write(rel: string, content: string) { return this.storage.write(this.abs(rel), content); }

  // ---------------------------------------------------------------- planning writes

  /**
   * Given proposed new contents for some docs, work out every doc that would change once links are
   * applied across the whole game (proposed docs first, then docs that only gain links).
   */
  async planChanges(proposed: { path: string; content: string; summary: string }[], current?: DocSet): Promise<DocChange[]> {
    current ??= await this.readAll();
    const next: DocSet = new Map(current);
    for (const p of proposed) next.set(clean(p.path), p.content);
    const linked = prepareDocs(next, this.folder);
    for (const p of NO_LINKS) if (current.has(p) && !proposed.some((x) => clean(x.path) === p)) linked.set(p, current.get(p)!);
    // GDD.md is the game's card in the gallery: it always carries the game name and cover.
    if (linked.has("GDD.md")) {
      const props = await this.cardProps(current);
      linked.set("GDD.md", setCoverEmbed(setProps(linked.get("GDD.md")!, props), props.cover ?? null));
    }
    const changes: DocChange[] = [];
    const seen = new Set<string>();
    for (const p of proposed) {
      const rel = clean(p.path);
      seen.add(rel);
      const after = linked.get(rel)!;
      const before = current.get(rel) ?? "";
      if (after !== before) changes.push({ path: rel, summary: p.summary, before, after });
    }
    for (const [rel, after] of linked) {
      if (seen.has(rel)) continue;
      const before = current.get(rel) ?? "";
      if (after !== before) changes.push({ path: rel, summary: "New links only", before, after });
    }
    return changes;
  }

  async apply(changes: DocChange[]): Promise<void> {
    for (const c of changes) await this.write(c.path, c.after);
  }

  /** Both-sides mismatches the game would have after these changes, limited to the docs they touch. */
  async issuesAfter(changes: DocChange[]): Promise<Issue[]> {
    const next = await this.readAll();
    for (const c of changes) next.set(c.path, c.after);
    return issuesTouching(checkConsistency(next, { folder: this.folder }), changes.map((c) => c.path));
  }

  async allIssues(): Promise<Issue[]> {
    return checkConsistency(await this.readAll(), { folder: this.folder });
  }

  async appendUpdateLog(request: string, applied: DocChange[]): Promise<void> {
    const date = new Date().toISOString().slice(0, 10);
    const links = applied.map((c) => `[[${this.folder}/${c.path.replace(/\.md$/, "")}|${c.path}]]`).join(", ");
    const existing = await this.read("UPDATES.md");
    await this.write("UPDATES.md", (existing ?? `# ${this.title} - Updates\n`) + `\n## ${date}\n${request.trim()}\n\nChanged: ${links}\n`);
  }

  // ---------------------------------------------------------------- extract

  /** Plan extracting the section at a line (the cursor) or with a heading, from a doc in this game. */
  async planExtract(parentRel: string, where: { line: number } | { heading: string }): Promise<ExtractPlan> {
    const md = await this.read(parentRel);
    if (md === null) throw new Error(`${parentRel} doesn't exist.`);
    const section = "line" in where ? sectionAtLine(md, where.line) : findSection(md, where.heading);
    if (!section) throw new Error("Put the cursor inside a section (below a ## or ### heading) to extract it.");
    const body = md.split("\n").slice(section.start + 1, section.end).join("\n");
    if (/<!--\s*ihagi:extract/.test(body.split("\n").slice(0, 3).join("\n"))) throw new Error(`“${section.title}” is already extracted. Open its doc from the link.`);
    if (!body.trim()) throw new Error(`“${section.title}” is empty, so there's nothing to extract.`);
    const docs = await this.readAll();
    return planExtract(parentRel, md, section, new Set(docs.keys()));
  }

  /** Ask the AI for the summary, then build the preview of both docs. */
  async prepareExtract(plan: ExtractPlan, provider: AIProvider, platform: string): Promise<DocChange[]> {
    const [result] = await summarizeWithAI(provider, platform, [summaryRequestFor(plan)]);
    const parentMd = (await this.read(plan.parentPath))!;
    const { parent, child } = buildExtract(plan, parentMd, this.title, result);
    return this.planChanges([
      { path: plan.parentPath, content: parent, summary: `“${plan.childTitle}” replaced by a summary and a link` },
      { path: plan.childPath, content: child, summary: "New doc" },
    ]);
  }

  // ---------------------------------------------------------------- regenerate

  async staleSummaries(): Promise<{ stale: StaleBlock[]; missing: StaleBlock[] }> {
    return staleBlocks(prepareDocs(await this.readAll(), this.folder));
  }

  /** Refresh every summary whose extracted doc changed. Returns the preview (empty if nothing is stale). */
  async prepareRegenerate(provider: AIProvider, platform: string): Promise<{ changes: DocChange[]; missing: StaleBlock[] }> {
    const current = await this.readAll();
    const out = await regenerate(prepareDocs(current, this.folder), (reqs) => summarizeWithAI(provider, platform, reqs));
    const proposed = [...out.changed].map((p) => ({ path: p, content: out.docs.get(p)!, summary: "Summaries refreshed" }));
    return { changes: await this.planChanges(proposed, current), missing: out.missing };
  }

  // ---------------------------------------------------------------- cover art (the gallery card)

  /** The cover link: whatever GDD.md already points to, else a cover.* file in the game folder. */
  async coverLink(current?: DocSet): Promise<string | null> {
    const gdd = current ? current.get("GDD.md") : await this.read("GDD.md");
    const existing = gdd ? parseFrontmatter(gdd).data.cover : undefined;
    if (typeof existing === "string" && existing.trim()) return existing;
    const file = (await this.storage.listFiles(this.folder)).find((n) => {
      const m = n.match(/^cover\.([a-z0-9]+)$/i);
      return m && IMAGE_EXT.includes(m[1].toLowerCase());
    });
    return file ? `[[${this.folder}/${file}]]` : null;
  }

  async cardProps(current?: DocSet): Promise<Record<string, string>> {
    const cover = await this.coverLink(current);
    return cover ? { game: this.title, cover } : { game: this.title };
  }

  // ---------------------------------------------------------------- sessions

  async loadSession(): Promise<SessionFile | null> {
    const raw = await this.storage.readData(this.abs(SESSION));
    if (!raw) return null;
    try {
      const s = JSON.parse(raw);
      return s?.version === 2 ? (s as SessionFile) : null;
    } catch {
      return null;
    }
  }

  async saveSession(s: SessionFile): Promise<void> {
    s.updatedAt = new Date().toISOString();
    await this.storage.writeData(this.abs(SESSION), JSON.stringify(s));
  }
}

function clean(p: string): string {
  return p.replace(/^\.?\/+/, "").replace(/\\/g, "/");
}
