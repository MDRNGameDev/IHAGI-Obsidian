// The GDD layout lives in data (gdd-v2.json) next to the skill text (SKILL.md).
// A v3 skill means swapping these two files, not rewriting the engine.

import layout from "./gdd-v2.json";

export interface SubsectionSpec {
  id: string;
  title: string;
  brief: string;
  /** Plain file name when extracted, e.g. "CHARACTERS" -> CHARACTERS.md */
  extractName: string;
  /** Where entries extracted from this doc go, e.g. "characters" -> characters/WREN.md */
  childFolder?: string;
  /** Frontmatter type for those entries: character, location, faction, lore, item, system, chapter */
  childType?: string;
}

export interface SectionSpec {
  id: string;
  title: string;
  extractName: string;
  subsections: SubsectionSpec[];
}

export interface GddSpec {
  id: string;
  title: string;
  docName: string;
  sections: SectionSpec[];
  /** Fields a Deepen interview covers, per doc type. */
  deepen: Record<string, string[]>;
}

export const SPEC = layout as GddSpec;

/** Find a section or subsection by the text of its heading, e.g. "3.3 Characters & Entities" or "3. World, Story & Characters". */
export function specForHeading(heading: string): (SubsectionSpec | SectionSpec) | null {
  const m = heading.trim().match(/^(\d+(?:\.\d+)?)\.?\s+/);
  if (!m) return null;
  for (const s of SPEC.sections) {
    if (s.id === m[1]) return s;
    const sub = s.subsections.find((x) => x.id === m[1]);
    if (sub) return sub;
  }
  return null;
}
