// Summary blocks: where an extracted section used to be, its parent keeps a short summary and a link.
// Plain HTML comments mark the block, so it survives in any markdown tool (Obsidian, Notion import, Hermes).
//
//   <!-- ihagi:extract src="CHARACTERS.md" hash="3f9a1c2b" -->
//   **Full details:** [[CHARACTERS|Characters & Entities]]
//
//   Short summary written by the AI…
//   <!-- /ihagi:extract -->

import { parseFrontmatter } from "../linking/frontmatter";

export interface SummaryBlock {
  /** Child doc path, relative to the game folder */
  src: string;
  hash: string;
  /** Line of the opening comment and the line after the closing comment (0-based, whole file) */
  start: number;
  end: number;
  summary: string;
}

const OPEN = /^<!--\s*ihagi:extract\s+src="([^"]+)"\s+hash="([^"]*)"\s*-->\s*$/;
const CLOSE = /^<!--\s*\/ihagi:extract\s*-->\s*$/;

/** A short, stable fingerprint of a doc's content, ignoring frontmatter, link markup and spacing. */
export function contentHash(md: string): string {
  const text = parseFrontmatter(md)
    .body.replace(/\[\[([^\]|\\]+)(?:\\?\|([^\]]+))?\]\]/g, (_w, t: string, alias?: string) => alias ?? t.split("/").pop()!)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // FNV-1a, 32-bit
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function findBlocks(md: string): SummaryBlock[] {
  const lines = md.split("\n");
  const out: SummaryBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const o = lines[i].match(OPEN);
    if (!o) continue;
    let j = i + 1;
    while (j < lines.length && !CLOSE.test(lines[j])) j++;
    if (j >= lines.length) break; // unclosed: ignore
    const inner = lines.slice(i + 1, j).filter((l) => !/^\*\*Full details:\*\*/.test(l)).join("\n").trim();
    out.push({ src: o[1], hash: o[2], start: i, end: j + 1, summary: inner });
    i = j;
  }
  return out;
}

export function renderBlock(src: string, hash: string, linkTitle: string, summary: string): string {
  const target = src.replace(/\.md$/i, "");
  return [
    `<!-- ihagi:extract src="${src}" hash="${hash}" -->`,
    `**Full details:** [[${target}|${linkTitle}]]`,
    "",
    summary.trim(),
    "<!-- /ihagi:extract -->",
  ].join("\n");
}

/** Replace the block for `src` with a new summary and hash. Returns the doc unchanged if there's no such block. */
export function replaceBlock(md: string, src: string, hash: string, summary: string): string {
  const b = findBlocks(md).find((x) => x.src === src);
  if (!b) return md;
  const lines = md.split("\n");
  const linkLine = lines.slice(b.start, b.end).find((l) => /^\*\*Full details:\*\*/.test(l));
  const titleMatch = linkLine?.match(/\|([^\]]+)\]\]/);
  const block = renderBlock(src, hash, titleMatch ? titleMatch[1] : src.replace(/\.md$/, ""), summary);
  // Keep a link line that the linker already rewrote to a full vault path.
  const rendered = linkLine ? block.replace(/^\*\*Full details:\*\*.*$/m, () => linkLine) : block;
  return [...lines.slice(0, b.start), rendered, ...lines.slice(b.end)].join("\n");
}
