// Merge: the reverse of Extract. An extracted doc goes back into its parent, in place of the summary block.
//
//   CHARACTERS.md (H1 "Ashen Reach - Characters", H2 "Kael Varn"…)
//     -> GDD.md "### 3.3 Characters & Entities" + "#### Kael Varn"…
//
// The text moves back word for word, its headings shifted to sit under the section's heading again.

import { parseFrontmatter } from "../linking/frontmatter";
import { findBlocks } from "./blocks";
import { listSections } from "./tree";

const stem = (p: string) => p.replace(/\.md$/i, "");

/** The doc whose summary block points at `childPath`, if any. */
export function parentOf(docs: Map<string, string>, childPath: string): string | null {
  for (const [path, md] of docs) if (path !== childPath && findBlocks(md).some((b) => b.src === childPath)) return path;
  return null;
}

/** The child's own text, without frontmatter or its title, headings shifted to sit `shift` levels deeper. */
export function mergedBody(childMd: string, shift: number): string {
  const lines = parseFrontmatter(childMd).body.split("\n");
  const title = lines.findIndex((l) => /^#\s+\S/.test(l));
  // Anything above the title is the cover block or blank lines; the title itself becomes the parent's heading.
  const body = title >= 0 ? lines.slice(title + 1) : lines;
  let fence: string | null = null;
  return body
    .map((l) => {
      const f = l.match(/^\s*(```|~~~)/);
      if (f) fence = fence ? (fence === f[1] ? null : fence) : f[1];
      if (fence || f) return l;
      const h = l.match(/^(#{1,6})(\s.*)$/);
      return h ? `${"#".repeat(Math.min(6, h[1].length + shift))}${h[2]}` : l;
    })
    .join("\n")
    .trim();
}

/** The parent with the summary block for `childPath` replaced by the child's full text. */
export function buildMerge(parentMd: string, childPath: string, childMd: string): string {
  const block = findBlocks(parentMd).find((b) => b.src === childPath);
  if (!block) throw new Error(`There's no summary of ${childPath} to merge it into.`);
  // The heading the block sits under decides how deep the child's headings go.
  const owner = listSections(parentMd).filter((s) => s.start < block.start && block.start < s.end).pop();
  const shift = owner ? owner.level - 1 : 0;
  const lines = parentMd.split("\n");
  const body = mergedBody(childMd, shift);
  const before = lines.slice(0, block.start);
  const after = lines.slice(block.end);
  while (before.length && before[before.length - 1].trim() === "") before.pop();
  while (after.length && after[0].trim() === "") after.shift();
  // Straight under its heading, as it was before the extract; a blank line otherwise.
  const gap = before.length && /^#{1,6}\s/.test(before[before.length - 1]) ? [] : [""];
  return [...before, ...gap, ...(body ? [body] : []), ...(after.length ? ["", ...after] : [""])].join("\n");
}

/** True when a [[link]] target points at the doc at `path` (relative to the game folder). */
function pointsAt(target: string, path: string, folder: string): boolean {
  const t = stem(target.split("#")[0].trim().replace(/\\$/, "")).toLowerCase();
  const p = stem(path).toLowerCase();
  return t === p || t === `${folder.toLowerCase()}/${p}`;
}

/**
 * Turn links to a doc that's going away into plain text (its alias, else `label`), so nothing is left
 * pointing at a missing page. Embeds of it are dropped the same way.
 */
export function unlinkDoc(md: string, path: string, folder: string, label: string): string {
  return md.replace(/!?\[\[([^\]|]+?)(?:\\?\|([^\]]+))?\]\]/g, (whole, target: string, alias?: string) =>
    pointsAt(target, path, folder) ? (alias ?? label) : whole,
  );
}

/** Docs extracted from `path` record it in "extracted-from"; true when this doc does. */
export function extractedFrom(md: string, path: string, folder: string): boolean {
  const v = parseFrontmatter(md).data["extracted-from"];
  const m = typeof v === "string" ? v.match(/\[\[([^\]|]+)/) : null;
  return !!m && pointsAt(m[1], path, folder);
}
