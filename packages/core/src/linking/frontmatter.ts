// A tiny frontmatter reader for the shapes the plugin writes:
//   key: value      key: [a, b, "c d"]      key:\n  - a\n  - b
// Kept dependency-free so it runs in tests and on mobile.

export interface Frontmatter {
  data: Record<string, string | string[]>;
  /** The frontmatter block including its --- lines and trailing newline, or "" */
  raw: string;
  body: string;
}

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

function splitInlineList(inner: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (const ch of inner) {
    if (q) {
      if (ch === q) q = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === ",") { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

export function parseFrontmatter(md: string): Frontmatter {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return { data: {}, raw: "", body: md };
  const data: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      const arr = (data[listKey] as string[]) ?? [];
      arr.push(unquote(item[1].replace(/\s+#.*$/, "")));
      data[listKey] = arr;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].replace(/\s+#.*$/, "").trim();
    if (val === "") { data[key] = []; listKey = key; continue; }
    listKey = null;
    if (val.startsWith("[") && val.endsWith("]")) data[key] = splitInlineList(val.slice(1, -1));
    else data[key] = unquote(val);
  }
  return { data, raw: m[0], body: md.slice(m[0].length) };
}

export function asList(v: string | string[] | undefined): string[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * Set top-level properties in a doc's frontmatter, creating the block if needed.
 * Used for plugin-owned properties (game, cover) that must survive Claude rewriting a doc.
 */
export function setProps(md: string, props: Record<string, string>): string {
  const keys = Object.keys(props);
  if (!keys.length) return md;
  const line = (k: string) => `${k}: ${JSON.stringify(props[k])}`;
  const { raw, body } = parseFrontmatter(md);
  if (!raw) return `---\n${keys.map(line).join("\n")}\n---\n${md}`;
  const inner = raw.replace(/^---\r?\n/, "").replace(/\r?\n---[ \t]*(\r?\n)?$/, "");
  const lines = inner === "" ? [] : inner.split(/\r?\n/);
  for (const k of keys) {
    const at = lines.findIndex((l) => new RegExp(`^${k}:`).test(l));
    if (at === -1) { lines.push(line(k)); continue; }
    // Drop an indented list that belonged to the old value.
    let end = at + 1;
    while (end < lines.length && /^\s+-\s/.test(lines[end])) end++;
    lines.splice(at, end - at, line(k));
  }
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

const COVER_BLOCK = /(^|\n)\n*<!--\s*ihagi:cover\s*-->[\s\S]*?<!--\s*\/ihagi:cover\s*-->[ \t]*(\n+|$)/;

/** The markdown that shows a cover property's image: an embed for a [[link]], an image for a URL. */
export function coverEmbed(link: string): string | null {
  const v = link.trim();
  const wiki = v.match(/^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/);
  if (wiki) return `![[${wiki[1]}|Cover art]]`;
  if (/^https?:\/\/\S+$/i.test(v)) return `![Cover art](${v})`;
  return null;
}

/**
 * Show the cover image in the doc body, right under the H1 title, inside plugin-owned markers so
 * it can be swapped or removed later. A null or unusable link removes the block.
 */
export function setCoverEmbed(md: string, link: string | null): string {
  const { raw, body } = parseFrontmatter(md);
  // Take the block out with the blank lines around it, leaving one blank line between its neighbours.
  const without = body.replace(COVER_BLOCK, (_m, lead: string, _tail: string, at: number) => (at === 0 && !lead ? "" : "\n\n"));
  const embed = link ? coverEmbed(link) : null;
  if (!embed) return raw + without;
  const block = `<!-- ihagi:cover -->\n${embed}\n<!-- /ihagi:cover -->`;
  const h1 = without.match(/^# .*(\r?\n|$)/m);
  if (!h1 || h1.index === undefined) return `${raw}${block}\n\n${without.replace(/^\n+/, "")}`;
  const at = h1.index + h1[0].length;
  const before = without.slice(0, at).replace(/\n?$/, "\n");
  const after = without.slice(at).replace(/^\n*/, "");
  return `${raw}${before}\n${block}\n\n${after}`;
}
