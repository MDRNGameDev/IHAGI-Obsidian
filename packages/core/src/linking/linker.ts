// Automatic linking: the first mention of each character, location, faction or lore item in
// every section becomes a wikilink to its doc. Pure functions: no Obsidian imports.

import { asList, parseFrontmatter } from "./frontmatter";

/** Doc types whose names become links. (Systems and chapters aren't linked: their names are everyday words.) */
export const ENTITY_TYPES = ["character", "location", "faction", "lore", "item"];

export interface Entity {
  /** Path relative to the game folder, e.g. "characters/WREN.md" */
  path: string;
  /** Spellings that become links, matched case-sensitively as whole words. */
  linkNames: string[];
}

/** Map of path (relative to the game folder) -> markdown */
export type DocSet = Map<string, string>;

export function isEntityDoc(md: string): boolean {
  const t = parseFrontmatter(md).data.type;
  return typeof t === "string" && ENTITY_TYPES.includes(t.toLowerCase());
}

export function entitiesFrom(docs: DocSet): Entity[] {
  const out: Entity[] = [];
  for (const [path, md] of docs) {
    if (!isEntityDoc(md)) continue;
    const { data } = parseFrontmatter(md);
    let names = asList(data["link-names"]);
    if (names.length === 0) names = [...asList(data.name), ...asList(data.aliases)];
    names = names.map((n) => n.trim()).filter((n) => n.length > 1);
    if (names.length) out.push({ path, linkNames: names });
  }
  return out;
}

const stripMd = (p: string) => p.replace(/\.md$/i, "");

/** Wikilink target for a doc in the game folder. Full vault paths keep two games from colliding. */
export function targetFor(folder: string, relPath: string): string {
  return `${folder}/${stripMd(relPath)}`;
}

/** Turn a wikilink target back into a game-relative path ("characters/WREN.md"), if it is one of ours. */
export function resolveTarget(target: string, folder: string, docPaths: Set<string>): string | null {
  let t = target.split("#")[0].split("^")[0].trim();
  t = stripMd(t);
  if (t.startsWith(folder + "/")) t = t.slice(folder.length + 1);
  const rel = t + ".md";
  if (docPaths.has(rel)) return rel;
  // Bare file name, e.g. [[WREN]]
  const byName = [...docPaths].filter((p) => stripMd(p).split("/").pop() === t);
  return byName.length === 1 ? byName[0] : null;
}

const WIKILINK = /(\\?)\[\[([^\]]+?)\]\]/g;

/** Rewrite Claude's game-relative wikilinks ([[MECHANICS]], [[characters/WREN|Wren]]) to full vault paths. */
export function normalizeLinks(md: string, folder: string, docPaths: Set<string>): string {
  return md.replace(/\[\[([^\]]+?)\]\]/g, (whole, inner: string) => {
    // Inside tables the alias pipe is written as \|
    const m = inner.match(/^(.*?)(\\?\|)(.*)$/);
    const target = m ? m[1] : inner;
    const rel = resolveTarget(target, folder, docPaths);
    if (!rel) return whole;
    const anchor = target.includes("#") ? target.slice(target.indexOf("#")) : "";
    const full = targetFor(folder, rel) + anchor;
    return m ? `[[${full}${m[2]}${m[3]}]]` : `[[${full}]]`;
  });
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Spans that must never be touched: existing wikilinks, markdown links, inline code, bare URLs.
const PROTECTED = /(<!--.*?-->|\[\[[^\]]*\]\]|`[^`]*`|!?\[[^\]]*\]\([^)]*\)|https?:\/\/\S+)/g;

export interface LinkOptions {
  folder: string;
  /** The doc being linked, relative to the game folder (it never links to itself). */
  selfPath: string;
  entities: Entity[];
  docPaths: Set<string>;
}

/** Link the first mention of each entity in every section (each heading starts a new section). */
export function linkMentions(md: string, opt: LinkOptions): string {
  const { raw, body } = parseFrontmatter(md);
  const nameToEntity = new Map<string, Entity>();
  for (const e of opt.entities) {
    if (e.path === opt.selfPath) continue;
    for (const n of e.linkNames) if (!nameToEntity.has(n)) nameToEntity.set(n, e);
  }
  if (nameToEntity.size === 0) return md;
  // Longest names first, so "Old Hollis" wins over "Hollis".
  const names = [...nameToEntity.keys()].sort((a, b) => b.length - a.length);
  const nameRe = new RegExp(`(?<![\\p{L}\\p{N}_])(${names.map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`, "gu");

  let linked = new Set<string>(); // entity paths linked in the current section
  let fence: string | null = null;
  const lines = body.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```|~~~)/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    if (/^#{1,6}\s/.test(line)) { linked = new Set(); continue; }

    const inTable = line.trimStart().startsWith("|");
    const pipe = inTable ? "\\|" : "|";
    let out = "";
    let last = 0;
    PROTECTED.lastIndex = 0;
    const spans: { start: number; end: number; text: string }[] = [];
    for (let m; (m = PROTECTED.exec(line)); ) spans.push({ start: m.index, end: m.index + m[0].length, text: m[0] });

    const linkFree = (text: string) =>
      text.replace(nameRe, (hit: string) => {
        const e = nameToEntity.get(hit)!;
        if (linked.has(e.path)) return hit;
        linked.add(e.path);
        return `[[${targetFor(opt.folder, e.path)}${pipe}${hit}]]`;
      });

    for (const s of spans) {
      out += linkFree(line.slice(last, s.start));
      // An existing link to an entity counts as its first mention in this section.
      const wl = s.text.match(/^\[\[([^\]|\\]+)/);
      if (wl) {
        const rel = resolveTarget(wl[1], opt.folder, opt.docPaths);
        if (rel) linked.add(rel);
      }
      out += s.text;
      last = s.end;
    }
    out += linkFree(line.slice(last));
    lines[i] = out;
  }
  return raw + lines.join("\n");
}

/**
 * Prepare the whole game for saving: normalize Claude's links, then link mentions in every doc.
 * `all` is every doc in the game as it would be after the pending writes. Returns the final
 * content of every doc; compare with the vault to find which ones actually change (including
 * docs that gain links because a new character or place appeared).
 */
export function prepareDocs(all: DocSet, folder: string): DocSet {
  const docPaths = new Set(all.keys());
  const normalized: DocSet = new Map();
  for (const [p, md] of all) normalized.set(p, normalizeLinks(md, folder, docPaths));
  const entities = entitiesFrom(normalized);
  const out: DocSet = new Map();
  for (const [p, md] of normalized) {
    const linkedMd = linkMentions(md, { folder, selfPath: p, entities, docPaths });
    out.set(p, linkedMd);
  }
  return out;
}
