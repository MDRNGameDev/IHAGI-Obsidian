import type { ToolDef } from "./types";

/** Tools that stop the loop and wait for the developer. */
export const PAUSING_TOOLS = new Set(["show_reading", "ask_question", "propose_drafts", "review_gdd", "propose_changes", "finish"]);

const str = { type: "string" };
const strArr = { type: "array", items: { type: "string" } };

export const TOOLS: ToolDef[] = [
  {
    name: "show_reading",
    description:
      "Step 2 of the skill: post 'How I read your idea' (one entry per GDD section). Shown as a review screen where the developer can correct misreads. Returns JSON: {corrections}.",
    input_schema: {
      type: "object",
      properties: {
        sections: { type: "array", items: { type: "object", properties: { doc: str, summary: str }, required: ["doc", "summary"] } },
        focus: { type: "string", description: "Mechanics, Story, or Story & Mechanics" },
        conflicts: strArr,
        cut_suggestions: { ...strArr, description: "Ideas that don't serve a likely pillar" },
        near_empty: { ...strArr, description: "Subsections that look like they'll be near-empty, e.g. '6.1 Technical Architecture: no multiplayer'" },
        round_order: strArr,
      },
      required: ["sections", "focus", "conflicts", "cut_suggestions", "near_empty", "round_order"],
    },
  },
  {
    name: "ask_question",
    description:
      "Ask the developer ONE interview question. Returns their answer as text. Special answers: 'SKIPPED' (write it as [O] in the doc), 'YOU_DECIDE' (make the call, mark it [A]), 'PROCEED' (developer said to proceed: treat all remaining questions as skipped, per the skill).",
    input_schema: {
      type: "object",
      properties: {
        doc: { type: "string", description: "Subsection label, e.g. '2.2 Controls & Camera', or '3.3 Characters · Wren' in a sub-round, or the doc being deepened" },
        topic: { type: "string", description: "Short topic, e.g. 'Failure state'" },
        question: str,
        options: {
          type: "array",
          items: { type: "object", properties: { label: str, recommended: { type: "boolean" } }, required: ["label"] },
          description: "2-4 concrete options; mark at most one recommended. Empty for free-text questions.",
        },
        allow_other: { type: "boolean", description: "Show a 'Something else' box. Default true." },
      },
      required: ["doc", "topic", "question", "options"],
    },
  },
  {
    name: "update_tracker",
    description:
      "Update the coverage tracker at the top of the panel. Call it whenever the round, question number or sub-round changes, in the same turn as the next ask_question (before it). Returns 'ok'.",
    input_schema: {
      type: "object",
      properties: {
        done: strArr,
        current: str,
        pending: strArr,
        detail: { type: "string", description: "The question number only, e.g. 'Question 3'" },
        sub_items: {
          type: "array",
          description: "Sub-rounds inside the current doc (characters, locations, factions, lore items)",
          items: { type: "object", properties: { name: str, state: { type: "string", enum: ["done", "current", "pending"] } }, required: ["name", "state"] },
        },
      },
      required: ["done", "current", "pending"],
    },
  },
  {
    name: "propose_drafts",
    description:
      "Show drafted list entries (items, quests, minor characters, minor world entries...) for approval. The developer approves, edits or drops each. Returns JSON: {approved: [entries with final fields], dropped: [ids]}. Only approved entries may go in the doc.",
    input_schema: {
      type: "object",
      properties: {
        doc: str,
        intro: str,
        columns: strArr,
        entries: {
          type: "array",
          items: { type: "object", properties: { id: str, fields: { type: "object", additionalProperties: { type: "string" } } }, required: ["id", "fields"] },
        },
      },
      required: ["doc", "intro", "columns", "entries"],
    },
  },
  {
    name: "write_gdd_part",
    description:
      "Write one part of GDD.md after every round is done: 'header' (title + legend line), then '1' to '6' (each section with all its subsections, starting at its '## N. Title' heading), then 'footer' (the Cut / Skipped / AI's picks lines). Call once per part, in order; calling a part again replaces it. Returns 'ok'. Then call review_gdd.",
    input_schema: {
      type: "object",
      properties: {
        part: { type: "string", enum: ["header", "1", "2", "3", "4", "5", "6", "footer"] },
        content: { type: "string", description: "Markdown for this part only" },
      },
      required: ["part", "content"],
    },
  },
  {
    name: "review_gdd",
    description:
      "Show the assembled GDD.md to the developer. They save it or keep refining. Returns 'SAVED' or 'REFINE: <their note>'. On REFINE, rewrite only the parts that change with write_gdd_part, then call review_gdd again.",
    input_schema: {
      type: "object",
      properties: {
        checks: { type: "array", items: { type: "string" }, description: "Gap-check lines that passed, e.g. 'Failure state asked directly (2.3)'" },
        skipped: { type: "array", items: { type: "string" }, description: "Every [O] item" },
        picks: { type: "array", items: { type: "string" }, description: "Every [A] item" },
      },
      required: ["checks", "skipped", "picks"],
    },
  },
  {
    name: "propose_changes",
    description:
      "For Deepen and Update idea: propose new full contents for every affected doc (and the other side of any relationship). Never rewrite a summary block (<!-- ihagi:extract ... -->): the plugin refreshes those itself. The developer reviews a before/after for each and applies or skips it. Returns JSON: {applied: [paths], skipped: [paths]}.",
    input_schema: {
      type: "object",
      properties: {
        changes: {
          type: "array",
          items: { type: "object", properties: { path: str, summary: str, content: str }, required: ["path", "summary", "content"] },
        },
      },
      required: ["changes"],
    },
  },
  {
    name: "read_doc",
    description: "Read a doc in the game folder. Path relative to the game folder. Returns its markdown, or 'NOT FOUND'.",
    input_schema: { type: "object", properties: { path: str }, required: ["path"] },
  },
  {
    name: "finish",
    description: "End the session. 'summary' is the closing message (for a new game: the skill's closing summary).",
    input_schema: { type: "object", properties: { summary: str }, required: ["summary"] },
  },
];

/** One-shot tool for summaries (extract and regenerate). Not part of the interview. */
export const SUMMARY_TOOL: ToolDef = {
  name: "submit_summaries",
  description: "Return one summary per requested doc.",
  input_schema: {
    type: "object",
    properties: {
      summaries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: str,
            summary: { type: "string", description: "2-5 sentences or a short bullet list in markdown, concrete, no new facts" },
            type: { type: "string", enum: ["character", "location", "faction", "lore", "item", "system", "chapter", "doc"], description: "Only for entity docs: refine the type if needed" },
            name: str,
            aliases: strArr,
            link_names: { ...strArr, description: "Exact spellings that should become links (case-sensitive). Leave out everyday words." },
          },
          required: ["id", "summary"],
        },
      },
    },
    required: ["summaries"],
  },
};
