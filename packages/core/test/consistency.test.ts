import { test } from "node:test";
import assert from "node:assert/strict";
import { checkConsistency } from "../src/linking/consistency.ts";
import { prepareDocs, type DocSet } from "../src/linking/linker.ts";

const F = "Games/Starfall";
const ch = (name: string, body: string, extra = "") => `---\ntype: character\nname: ${name}\n${extra}---\n# Starfall - ${name}\n\n${body}`;
const rel = (rows: string[]) => `## Relationships\n| Character | Relationship | How it plays out |\n|---|---|---|\n${rows.join("\n")}\n`;

function base(): DocSet {
  return new Map([
    ["characters/WREN.md", ch("Wren", `## Name\nWren, apprentice of the Lampwrights.\n\n${rel(["| Old Hollis | Mentor | Gives her first jobs |"])}`, "aliases: [The New Keeper]\n")],
    ["characters/HOLLIS.md", ch("Hollis", `## Name\nHollis, leader of the Lampwrights.\n\n${rel(["| Wren | Apprentice | Hides the truth |"])}`, "aliases: [Old Hollis]\n")],
    ["factions/THE_LAMPWRIGHTS.md", "---\ntype: faction\nname: The Lampwrights\naliases: [Lampwrights]\n---\n# Starfall - The Lampwrights\n\n## Leader\nHollis\n\n## Base\nLamp Rock\n\n## Relationships\n| Faction | Relationship | How |\n|---|---|---|\n| The Tide Court | Rival | Fights over the light |\n"],
    ["factions/THE_TIDE_COURT.md", "---\ntype: faction\nname: The Tide Court\n---\n# Starfall - The Tide Court\n\n## Relationships\n| Faction | Relationship | How |\n|---|---|---|\n| The Lampwrights | Rival | Wants the light out |\n"],
    ["locations/LAMP_ROCK.md", "---\ntype: location\nname: Lamp Rock\n---\n# Starfall - Lamp Rock\n\n## Who Lives or Rules Here\nThe Lampwrights.\n"],
    ["lore/THE_FIRST_STAR.md", "---\ntype: lore\nname: The First Star\n---\n# Starfall - The First Star\n\n## Who Has or Wants It\nHollis keeps it; the Tide Court wants it.\n"],
  ]);
}

test("a consistent game has no issues, before and after linking", () => {
  const docs = base();
  // Holders must mention the artifact.
  docs.set("characters/HOLLIS.md", docs.get("characters/HOLLIS.md")! + "\n## Story\nHe hides the First Star.\n");
  docs.set("factions/THE_TIDE_COURT.md", docs.get("factions/THE_TIDE_COURT.md")! + "\n## Beliefs & Goals\nClaim The First Star.\n");
  assert.deepEqual(checkConsistency(docs, { folder: F }), []);
  assert.deepEqual(checkConsistency(prepareDocs(docs, F), { folder: F }), [], "wikilinks (with \\| in tables) still count");
});

test("one-sided character relationship is flagged", () => {
  const docs = base();
  docs.set("characters/HOLLIS.md", ch("Hollis", "## Name\nHollis, leader of the Lampwrights.\n\n" + rel([]), "aliases: [Old Hollis]\n"));
  const issues = checkConsistency(docs, { folder: F });
  const m = issues.find((i) => i.docs[0] === "characters/WREN.md" && i.docs[1] === "characters/HOLLIS.md");
  assert.ok(m, JSON.stringify(issues));
  assert.match(m!.message, /Wren lists Hollis under Relationships \(Mentor\), but Hollis' doc doesn't list Wren/);
});

test("leader, base and holder mismatches are flagged", () => {
  const docs = base();
  docs.set("characters/HOLLIS.md", ch("Hollis", "## Name\nHollis, a retired keeper.\n\n" + rel(["| Wren | Apprentice | x |"])));
  docs.set("locations/LAMP_ROCK.md", "---\ntype: location\nname: Lamp Rock\n---\n# Starfall - Lamp Rock\n\n## Who Lives or Rules Here\nNobody.\n");
  const msgs = checkConsistency(docs, { folder: F }).map((i) => i.message);
  assert.ok(msgs.some((m) => /names Hollis as its leader/.test(m)), msgs.join("\n"));
  assert.ok(msgs.some((m) => /base is Lamp Rock/.test(m)), msgs.join("\n"));
  assert.ok(msgs.some((m) => /First Star says Hollis has or wants it/.test(m)), msgs.join("\n"));
  assert.ok(msgs.some((m) => /First Star says The Tide Court has or wants it/.test(m)), msgs.join("\n"));
});

test("docs that don't exist yet are never flagged", () => {
  const docs: DocSet = new Map([["characters/WREN.md", base().get("characters/WREN.md")!]]);
  assert.deepEqual(checkConsistency(docs, { folder: F }), []);
});
