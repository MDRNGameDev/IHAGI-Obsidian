// Both-sides checks for the world and cast docs. Pure functions: no Obsidian imports.
//
//  1. Character relationships: if A's Relationships table lists B, B's must list A.
//  2. Faction relationships: the same, between factions.
//  3. Faction leader: the leader's character doc names the faction (in Name, as a title or role).
//  4. Faction base: the base location lists the faction under "Who Lives or Rules Here".
//  5. Lore holders: every character or faction that has or wants a lore item mentions it in its own doc.
//
// A check only runs when both docs exist, so docs that haven't been written yet are never flagged.

import { asList, parseFrontmatter } from "./frontmatter";
import { resolveTarget, type DocSet } from "./linker";

export interface Issue {
  message: string;
  /** Docs involved, relative to the game folder. The second one is usually the one to fix. */
  docs: string[];
}

type Kind = "character" | "location" | "faction" | "lore";

interface Info {
  path: string;
  kind: Kind;
  name: string;
  names: string[];
  md: string;
}

const FOLDER_KIND: Record<string, Kind> = { characters: "character", locations: "location", levels: "location", factions: "faction", lore: "lore" };

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "Hollis's", "The Lampwrights'" */
function poss(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

function infoFor(path: string, md: string): Info | null {
  // The frontmatter type decides; the folder is only a fallback for docs written without one.
  const { data } = parseFrontmatter(md);
  const t = String(data.type ?? "").toLowerCase();
  const folderKind = FOLDER_KIND[path.split("/")[0]];
  const kind = (["character", "location", "faction", "lore"].includes(t) ? t : !t ? folderKind : undefined) as Kind | undefined;
  if (!kind) return null;
  const stem = path.split("/")[1].replace(/\.md$/i, "");
  const name = asList(data.name)[0] ?? stem.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const base = [name, ...asList(data.aliases), ...asList(data["link-names"])].map((n) => n.trim());
  // "The First Star" is also written "the First Star" or "First Star" in prose.
  const variants = base.flatMap((n) => (/^the\s+/i.test(n) ? [n, n.replace(/^the\s+/i, "")] : [n]));
  const names = [...new Set(variants.filter((n) => n.length > 1))];
  return { path, kind, name, names, md };
}

/** The text of a section, found by heading ("## Leader") or by a bold label line ("**Leader** - ..."). */
export function section(md: string, label: string): string | null {
  const body = parseFrontmatter(md).body;
  const lines = body.split("\n");
  const want = label.toLowerCase();
  const clean = (s: string) => s.replace(/[*_`]/g, "").replace(/[:\s-]+$/, "").trim().toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h && clean(h[2]) === want) {
      const level = h[1].length;
      const out: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const h2 = lines[j].match(/^(#{1,6})\s/);
        if (h2 && h2[1].length <= level) break;
        out.push(lines[j]);
      }
      return out.join("\n");
    }
    const b = lines[i].match(/^\s*(?:[-*]\s+)?\*\*([^*]+)\*\*\s*[:\-–—]?\s*(.*)$/);
    if (b && clean(b[1]) === want) return b[2];
  }
  return null;
}

/** Table rows of a section (header and separator rows skipped), as arrays of cells. */
function tableRows(text: string): string[][] {
  const rows = text.split("\n").filter((l) => l.trim().startsWith("|"));
  return rows
    .slice(1)
    .filter((l) => !/^\s*\|?\s*:?-{2,}/.test(l))
    // Split on pipes that are not escaped (\| is the alias pipe inside wikilinks in tables).
    .map((l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("\\|").join("\uE000").split("|").map((c) => c.split("\uE000").join("\\|").trim()));
}

export interface CheckOptions {
  folder: string;
}

export function checkConsistency(docs: DocSet, opt: CheckOptions): Issue[] {
  const docPaths = new Set(docs.keys());
  const infos = new Map<string, Info>();
  for (const [p, md] of docs) {
    const i = infoFor(p, md);
    if (i) infos.set(p, i);
  }
  const all = [...infos.values()];
  // One regex per entity over all its names, matched case-sensitively as whole words.
  const nameRes = new Map<string, RegExp>(
    all.map((e) => [e.path, new RegExp(`(?<![\\p{L}\\p{N}_])(?:${e.names.sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![\\p{L}\\p{N}_])`, "u")]),
  );

  /** Which entities a piece of text refers to, by wikilink or by name. */
  const refs = (text: string | null, kinds: Kind[], self: string): Info[] => {
    if (!text) return [];
    const found = new Set<string>();
    for (const m of text.matchAll(/\[\[([^\]|\\#^]+)/g)) {
      const rel = resolveTarget(m[1], opt.folder, docPaths);
      if (rel && infos.has(rel)) found.add(rel);
    }
    const plain = text.replace(/\[\[[^\]]*\]\]/g, " ");
    for (const e of all) if (nameRes.get(e.path)!.test(plain)) found.add(e.path);
    found.delete(self);
    return [...found].map((p) => infos.get(p)!).filter((e) => kinds.includes(e.kind));
  };

  const mentions = (doc: Info, target: Info, sectionLabel?: string): boolean => {
    const text = sectionLabel ? (section(doc.md, sectionLabel) ?? parseFrontmatter(doc.md).body) : parseFrontmatter(doc.md).body;
    return refs(text, [target.kind], doc.path).some((r) => r.path === target.path);
  };

  const issues: Issue[] = [];

  // 1 and 2: relationship tables, both sides.
  for (const kind of ["character", "faction"] as Kind[]) {
    const rels = new Map<string, Map<string, string>>(); // path -> (other path -> relationship)
    for (const e of all.filter((x) => x.kind === kind)) {
      const m = new Map<string, string>();
      for (const row of tableRows(section(e.md, "Relationships") ?? "")) {
        for (const other of refs(row[0] ?? "", [kind], e.path)) m.set(other.path, row[1] ?? "");
      }
      rels.set(e.path, m);
    }
    for (const [a, others] of rels) {
      for (const [b, rel] of others) {
        if (rels.get(b)?.has(a)) continue;
        const A = infos.get(a)!, B = infos.get(b)!;
        issues.push({
          message: `${A.name} lists ${B.name} under Relationships${rel ? ` (${rel})` : ""}, but ${poss(B.name)} doc doesn't list ${A.name}.`,
          docs: [a, b],
        });
      }
    }
  }

  for (const f of all.filter((x) => x.kind === "faction")) {
    // 3: leader
    for (const c of refs(section(f.md, "Leader"), ["character"], f.path)) {
      if (!mentions(c, f, "Name")) {
        issues.push({ message: `${f.name} names ${c.name} as its leader, but ${poss(c.name)} doc doesn't say they lead ${f.name}.`, docs: [f.path, c.path] });
      }
    }
    // 4: base
    for (const l of refs(section(f.md, "Base"), ["location"], f.path)) {
      if (!mentions(l, f, "Who Lives or Rules Here")) {
        issues.push({ message: `${poss(f.name)} base is ${l.name}, but ${poss(l.name)} doc doesn't list ${f.name} under Who Lives or Rules Here.`, docs: [f.path, l.path] });
      }
    }
  }

  // 5: lore holders
  for (const x of all.filter((e) => e.kind === "lore")) {
    for (const h of refs(section(x.md, "Who Has or Wants It"), ["character", "faction"], x.path)) {
      if (!mentions(h, x)) {
        issues.push({ message: `${x.name} says ${h.name} has or wants it, but ${poss(h.name)} doc never mentions ${x.name}.`, docs: [x.path, h.path] });
      }
    }
  }

  return issues;
}

/** Only the issues that involve at least one of these docs. */
export function issuesTouching(issues: Issue[], paths: Iterable<string>): Issue[] {
  const set = new Set(paths);
  return issues.filter((i) => i.docs.some((d) => set.has(d)));
}
