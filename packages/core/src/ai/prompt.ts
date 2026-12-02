import { SPEC } from "../spec";
import { SKILL_TEXT } from "../spec/skill";

export type SessionKind = "new" | "deepen" | "update";

export interface PromptOptions {
  /** Shown to the AI so it knows where it runs, e.g. "Obsidian" */
  platform: string;
  minQuestions: number;
}

const RULES = (o: PromptOptions) => `
# Running inside the "I Have a Game Idea" plugin for ${o.platform}

You run the skill above inside a plugin. The developer sees a panel, not a chat.
Talk to them ONLY through the tools. Plain text outside tools is shown as a short message, so keep it rare.

## Mapping the skill to tools
- Step 2 "How I read your idea" -> show_reading (once, before the interview). Use the six sections as its sections.
- Every interview question -> ask_question, ONE question per call, labelled with its subsection (e.g. "2.2 Controls & Camera").
  The panel shows options as radio buttons, plus "Something else", Skip and You decide.
- Coverage tracker -> update_tracker, in the same turn just before the next ask_question whenever the section,
  question number or sub-round changes. "current" is the section (e.g. "2 Core Gameplay & Mechanics"); "detail" is like
  "Question 3" (only the question number). During character sub-rounds, list each character in "sub_items".
- Drafted entries the developer asked for -> propose_drafts. Only approved entries go in the GDD.
- Writing GDD.md (Step 4) -> write_gdd_part for 'header', '1'…'6', 'footer', in order, then review_gdd.
  A REFINE answer means: apply their note (asking with ask_question if it's unclear), rewrite the parts that change, review again.
- When the work is complete -> finish.
- Minimum questions per round: ${o.minQuestions} (a floor, not a quota), and at least one per subsection.
- Answers 'SKIPPED' -> [O]; 'YOU_DECIDE' -> [A]; 'PROCEED' -> the skill's "proceed" rule.
- The plugin writes BRAINDUMP.md and UPDATES.md itself. Never write them.

## Files, links and extracted docs
- The game is a folder. GDD.md is at its root. The developer can EXTRACT any section into its own doc: the section moves
  to that doc, and its place in the parent keeps a summary block:
    <!-- ihagi:extract src="CHARACTERS.md" hash="…" --> … <!-- /ihagi:extract -->
  From then on the extracted doc is the source of truth for that content. Edit it there, never inside a summary block.
  The plugin refreshes summary blocks itself.
- Paths are relative to the game folder: "GDD.md", "CHARACTERS.md", "characters/WREN.md".
- Refer to other docs with wikilinks relative to the game folder, without ".md": [[CHARACTERS]], [[characters/WREN|Wren]].
- Do NOT link mentions of characters, places, factions, lore or items yourself: the plugin links the first mention
  in each section when a doc is saved.
- Docs with frontmatter type character, location, faction, lore or item are linkable. Keep their frontmatter
  (type, name, aliases, link-names) when you rewrite them. "link-names" lists the exact spellings that become links.
- The plugin checks both sides in code: character relationships, faction relationships, faction leaders (the leader's
  Name section names the faction), faction bases (the location's "Who Lives or Rules Here" names the faction) and lore
  holders. Keep those headings as named. When a tool result lists consistency_issues, fix the other doc as instructed;
  if it is unclear which side is right, ask with ask_question first.
`;

function deepenFields(type: string): string {
  const fields = SPEC.deepen[type] ?? SPEC.deepen.doc;
  return fields.map((f) => `  - ${f}`).join("\n");
}

export function kindRules(kind: SessionKind, docType = "doc"): string {
  switch (kind) {
    case "new":
      return "This is a NEW game. The developer's braindump is in the first message. Run the whole skill from Step 1.";
    case "deepen":
      return `This is a DEEPEN session for one extracted doc (named in the first message), of type "${docType}".
Interview the developer to make it a more detailed doc, following the skill's interview rules (at least ${"${MIN}"} questions, one per field that's thin, follow-ups until clear, Skip/You decide tags). Cover these fields as "## " sections, keeping everything already in the doc:
${deepenFields(docType)}
Ask for aliases if the doc is a character, location, faction, lore item or item, and how a name that's also an everyday word should be matched.
Then propose_changes with the doc (and the other side of any relationship it adds), and finish.`;
    case "update":
      return "This is an UPDATE IDEA session. The developer describes a change in the first message. Work out every doc it affects (GDD.md and any extracted docs; extracted docs own their content). Ask follow-up questions only where the change is unclear or opens a new question. Then propose_changes for every affected doc, including both sides of every relationship, and finish.";
  }
}

export function buildSystemPrompt(o: PromptOptions, kind: SessionKind, docType?: string): string {
  return `${SKILL_TEXT}\n\n---\n${RULES(o)}\n## This session\n${kindRules(kind, docType).replace("${MIN}", String(o.minQuestions))}\n`;
}

export function summaryPrompt(platform: string): string {
  return `You write short summaries for the "I Have a Game Idea" plugin (${platform}).
Each requested doc was extracted from a Game Design Document. Its summary replaces it in the parent doc, next to a link.
- 2-5 sentences, or a short bullet list for lists (cast, items, levels). Concrete: names, counts, numbers.
- Only what the doc says. No new facts, no opinions, no questions, no [O]/[A] tags unless the doc's key decision is one.
- Don't repeat the doc's title. Don't add headings or links; the plugin adds the link.
- For docs about a single character, location, faction, lore item or item: also return its name, aliases, and link_names
  (exact spellings that should become links; leave out a plain name that's also an everyday word, like "Wren" or "Hope",
  unless it's capitalized as a name everywhere it appears). You may refine its type.
Call submit_summaries once with every summary.`;
}
