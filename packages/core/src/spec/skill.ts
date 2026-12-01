// Kept apart from index.ts so the rest of the core (and its tests) never needs a .md loader.
import SKILL from "./SKILL.md";

export const SKILL_TEXT: string = SKILL.startsWith("---") ? SKILL.replace(/^---[\s\S]*?\n---\s*\n/, "") : SKILL;
