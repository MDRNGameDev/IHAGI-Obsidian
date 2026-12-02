import type { Message, ToolResultBlock, ToolUseBlock } from "../ai/types";
import type { SessionKind } from "../ai/prompt";

export type { SessionKind };

export interface QuestionOption { label: string; recommended?: boolean }

export interface Tracker {
  done: string[];
  current: string;
  pending: string[];
  /** e.g. "Question 3" */
  detail?: string;
  /** Sub-rounds inside the current section (e.g. one per character) */
  subItems?: { name: string; state: "done" | "current" | "pending" }[];
}

export interface ReadingSection { doc: string; summary: string }

export interface DraftEntry { id: string; fields: Record<string, string> }

export interface DocChange {
  /** Path relative to the game folder, e.g. "characters/WREN.md" */
  path: string;
  summary: string;
  before: string; // "" for a new doc
  after: string;
  /** The doc goes to the trash (a merged doc); `after` is "" */
  removed?: boolean;
}

/** What the panel shows. Platforms render these however suits them. */
export type PanelState =
  | { kind: "idle" }
  | { kind: "thinking"; label: string; /** Lines the view cycles through while waiting */ lines?: string[] }
  | { kind: "error"; message: string }
  | { kind: "reading"; toolId: string; sections: ReadingSection[]; focus: string; conflicts: string[]; cutSuggestions: string[]; roundOrder: string[]; nearEmpty: string[] }
  | { kind: "question"; toolId: string; doc: string; topic: string; question: string; options: QuestionOption[]; allowOther: boolean; userEcho?: string; multiline?: boolean;
      /** A previous question can be reopened with Back */ canGoBack?: boolean; /** The answer given before, when reopened with Back */ previous?: string }
  | { kind: "drafts"; toolId: string; doc: string; intro: string; columns: string[]; entries: DraftEntry[] }
  | { kind: "gddReady"; toolId: string; change: DocChange; checks: string[]; skipped: string[]; picks: string[]; issues: string[] }
  | { kind: "preview"; toolId: string; request: string; changes: DocChange[]; issues: string[] }
  | { kind: "message"; text: string }
  | { kind: "finished"; text: string };

/** The session as it stood when a question was on screen. Messages only grow, so their count is enough. */
export interface BackPoint {
  messageCount: number;
  pendingTools: ToolUseBlock[];
  collectedResults: ToolResultBlock[];
  tracker?: Tracker;
  gddParts?: Record<string, string>;
  /** What the developer answered, shown again when they go back */
  answer: string;
}

/** Everything needed to resume a session. Saved per game. */
export interface SessionFile {
  version: 2;
  kind: SessionKind;
  title: string;
  /** Game folder, e.g. "Games/Starfall" */
  folder: string;
  messages: Message[];
  pendingTools: ToolUseBlock[];
  collectedResults: ToolResultBlock[];
  tracker?: Tracker;
  /** The GDD as it's being written, part by part ("header", "1"…"6", "footer") */
  gddParts?: Record<string, string>;
  /** Deepen: the doc being deepened. Update: the developer's request. */
  target?: string;
  request?: string;
  docType?: string;
  consistencyRetries?: number;
  /** "static": the fixed question bank (Free, no key). Missing means "ai" (sessions from before tiers). */
  mode?: "static" | "ai";
  /** Where Back returns to: the session as it stood at each answered question, newest last. */
  backStack?: BackPoint[];
  /** Pro: the run the server counted when this session started. Resuming reuses it, so it counts once. */
  runId?: string;
  finished?: boolean;
  updatedAt: string;
}
