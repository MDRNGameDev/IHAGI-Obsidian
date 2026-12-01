// A doc's heading structure. Line numbers are 0-based over the whole file (frontmatter included),
// so they line up with an editor's cursor line.

export interface SectionNode {
  level: number;
  /** Heading text without the #'s, e.g. "3.3 Characters & Entities" */
  title: string;
  /** Line of the heading */
  start: number;
  /** First line after the section (next heading of the same or higher level, or end of file) */
  end: number;
  /** Titles of the enclosing headings, outermost first */
  path: string[];
}

function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) if (/^---\s*$/.test(lines[i])) return i + 1;
  return 0;
}

export function listSections(md: string): SectionNode[] {
  const lines = md.split("\n");
  const heads: { level: number; title: string; start: number }[] = [];
  let fence: string | null = null;
  for (let i = frontmatterEnd(lines); i < lines.length; i++) {
    const f = lines[i].match(/^\s*(```|~~~)/);
    if (f) { fence = fence ? (fence === f[1] ? null : fence) : f[1]; continue; }
    if (fence) continue;
    const h = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) heads.push({ level: h[1].length, title: h[2].trim(), start: i });
  }
  return heads.map((h, idx) => {
    let end = lines.length;
    for (let j = idx + 1; j < heads.length; j++) if (heads[j].level <= h.level) { end = heads[j].start; break; }
    const path: string[] = [];
    for (let j = idx - 1, lvl = h.level; j >= 0; j--) if (heads[j].level < lvl) { path.unshift(heads[j].title); lvl = heads[j].level; }
    return { ...h, end, path };
  });
}

/** The innermost section containing a line (e.g. the cursor). H1 titles are never returned. */
export function sectionAtLine(md: string, line: number): SectionNode | null {
  const hits = listSections(md).filter((s) => s.level > 1 && s.start <= line && line < s.end);
  return hits.length ? hits[hits.length - 1] : null;
}

export function findSection(md: string, title: string): SectionNode | null {
  const t = title.trim().toLowerCase();
  return listSections(md).find((s) => s.title.toLowerCase() === t) ?? null;
}

/** The text under a heading (heading line excluded). */
export function sectionBody(md: string, s: SectionNode): string {
  return md.split("\n").slice(s.start + 1, s.end).join("\n");
}

/** Replace the text under a heading, keeping the heading line. */
export function replaceSectionBody(md: string, s: SectionNode, body: string): string {
  const lines = md.split("\n");
  const tail = lines.slice(s.end);
  const sep = tail.length && body.trim() !== "" && !body.endsWith("\n") ? "\n" : "";
  return [...lines.slice(0, s.start + 1), body.replace(/^\n*/, "") + sep, ...tail].join("\n");
}

/** Heading text without numbering: "3.3 Characters & Entities" -> "Characters & Entities" */
export function plainTitle(title: string): string {
  return title.replace(/^\d+(?:\.\d+)*\.?\s+/, "").trim();
}

/** "Old Hollis" -> "OLD_HOLLIS" (letters and digits only, any script). */
export function snakeName(title: string): string {
  return (
    plainTitle(title)
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "_")
      .replace(/^_+|_+$/g, "")
      .toUpperCase() || "UNTITLED"
  );
}
