// Extract: move a heading section into its own doc, leaving a summary block and a link behind.
//
//   GDD.md  "### 3.3 Characters & Entities"  ->  CHARACTERS.md
//   CHARACTERS.md  "## Wren"                 ->  characters/WREN.md   (type: character)
//
// The section moves word for word. The summary is written by the AI and approved in a preview.

import { SPEC, specForHeading, type SubsectionSpec } from "../spec";
import { parseFrontmatter } from "../linking/frontmatter";
import { contentHash, renderBlock } from "./blocks";
import { listSections, plainTitle, sectionBody, snakeName, type SectionNode } from "./tree";

export interface ExtractPlan {
  parentPath: string;
  section: SectionNode;
  childPath: string;
  /** Frontmatter type for the new doc ("character", "location"…) or "doc" */
  childType: string;
  /** The heading text without numbering, used as the new doc's title */
  childTitle: string;
  /** The moved text, with headings shifted so the section's own heading becomes the H1 */
  movedBody: string;
  /** Spec of the subsection when extracting from the GDD itself */
  spec: SubsectionSpec | null;
}

/** Everything an AI needs to write a summary (and, for entities, the name fields). */
export interface SummaryRequest {
  id: string;
  title: string;
  type: string;
  content: string;
}

export interface SummaryResult {
  id: string;
  summary: string;
  /** The AI may refine the type, e.g. a faction extracted from 3.1 Setting & Lore */
  type?: string;
  /** For entity docs: the spellings that should become links */
  name?: string;
  aliases?: string[];
  linkNames?: string[];
}

function uniquePath(path: string, existing: Set<string>): string {
  if (!existing.has(path)) return path;
  const stem = path.replace(/\.md$/i, "");
  for (let n = 2; ; n++) if (!existing.has(`${stem}_${n}.md`)) return `${stem}_${n}.md`;
}

/** The folder a section's entries go in: its own child folder (characters/), or its doc name in lower case (controls/). */
export function folderFor(spec: SubsectionSpec): string {
  return spec.childFolder ?? spec.extractName.toLowerCase();
}

/** The GDD subsection a heading sits inside, from its enclosing headings (innermost first). */
function enclosingSubsection(section: SectionNode): SubsectionSpec | null {
  for (let i = section.path.length - 1; i >= 0; i--) {
    const s = specForHeading(section.path[i]);
    if (s && "brief" in s) return s;
  }
  return null;
}

/** Which section of the GDD a doc was extracted from, via its frontmatter. */
function sectionOf(md: string): string | null {
  const v = parseFrontmatter(md).data.section;
  return typeof v === "string" ? v : null;
}

export function planExtract(parentPath: string, parentMd: string, section: SectionNode, existingPaths: Set<string>): ExtractPlan {
  if (section.level <= 1) throw new Error("The document title can't be extracted. Put the cursor inside a section.");
  const childTitle = plainTitle(section.title);
  let spec: SubsectionSpec | null = null;
  let childPath: string;
  let childType = "doc";

  const isGdd = parentPath === SPEC.docName;
  const headingSpec = isGdd ? specForHeading(section.title) : null;
  const entry = snakeName(section.title);
  if (headingSpec) {
    // A GDD section itself: a plain name at the game root, e.g. CHARACTERS.md
    spec = "brief" in headingSpec ? headingSpec : null;
    childPath = `${headingSpec.extractName}.md`;
  } else {
    // An entry inside a section (a character, a level, a system…) always goes in that section's folder,
    // whether its section was extracted first (CHARACTERS.md → characters/HARRY.md) or not
    // (GDD.md "3.3 Characters" › "Harry" → characters/HARRY.md).
    const fromGdd = isGdd ? enclosingSubsection(section) : null;
    const parentSpecId = isGdd ? null : sectionOf(parentMd);
    const owner = fromGdd ?? (parentSpecId ? SPEC.sections.flatMap((s) => s.subsections).find((s) => s.id === parentSpecId) ?? null : null);
    if (owner) {
      childPath = `${folderFor(owner)}/${entry}.md`;
      childType = owner.childType ?? "doc";
    } else {
      // Any other doc (an entry's own doc, a doc you made): a folder named after it, next to it,
      // e.g. characters/HARRY.md › "Backstory" → characters/harry/BACKSTORY.md
      const dir = parentPath.includes("/") ? parentPath.slice(0, parentPath.lastIndexOf("/") + 1) : "";
      const stem = parentPath.split("/").pop()!.replace(/\.md$/i, "");
      childPath = `${dir}${stem.toLowerCase()}/${entry}.md`;
    }
  }
  childPath = uniquePath(childPath, existingPaths);

  // Shift headings: the section's level becomes the new doc's H1 (written separately), its children start at H2.
  const shift = section.level - 1;
  const movedBody = sectionBody(parentMd, section)
    .split("\n")
    .map((l) => {
      const h = l.match(/^(#{1,6})(\s.*)$/);
      return h ? `${"#".repeat(Math.max(2, h[1].length - shift))}${h[2]}` : l;
    })
    .join("\n")
    .trim();

  return { parentPath, section, childPath, childType, childTitle, movedBody, spec };
}

export function summaryRequestFor(plan: ExtractPlan): SummaryRequest {
  return { id: plan.childPath, title: plan.childTitle, type: plan.childType, content: plan.movedBody };
}

function yamlList(xs: string[]): string {
  return `[${xs.map((x) => JSON.stringify(x)).join(", ")}]`;
}

/** Build the new doc and the parent's updated text. Paths are relative to the game folder. */
const TYPES = ["character", "location", "faction", "lore", "item", "system", "chapter", "doc"];

export function buildExtract(plan: ExtractPlan, parentMd: string, gameTitle: string, result: SummaryResult): { parent: string; child: string } {
  const type = plan.childType !== "doc" && result.type && TYPES.includes(result.type) ? result.type : plan.childType;
  const fm: string[] = [`type: ${type}`];
  if (type !== "doc") {
    const name = result.name?.trim() || plan.childTitle;
    const aliases = (result.aliases ?? []).filter((a) => a.trim() && a !== name);
    const linkNames = result.linkNames?.length ? result.linkNames : [name, ...aliases];
    fm.push(`name: ${JSON.stringify(name)}`, `aliases: ${yamlList(aliases)}`, `link-names: ${yamlList(linkNames)}`);
  }
  fm.push(`extracted-from: ${JSON.stringify(`[[${plan.parentPath.replace(/\.md$/i, "")}]]`)}`);
  if (plan.spec) fm.push(`section: ${JSON.stringify(plan.spec.id)}`);
  const child = `---\n${fm.join("\n")}\n---\n# ${gameTitle} - ${plan.childTitle}\n\n${plan.movedBody}\n`;

  const block = renderBlock(plan.childPath, contentHash(child), plan.childTitle, result.summary);
  const lines = parentMd.split("\n");
  const s = plan.section;
  const parent = [...lines.slice(0, s.start + 1), block, "", ...lines.slice(s.end)].join("\n");
  return { parent, child };
}

/** Sections in a doc that can be extracted (everything below the title that isn't already a summary block). */
export function extractableSections(md: string): SectionNode[] {
  return listSections(md).filter((s) => s.level > 1 && !/<!--\s*ihagi:extract/.test(sectionBody(md, s).split("\n").slice(0, 3).join("\n")));
}
