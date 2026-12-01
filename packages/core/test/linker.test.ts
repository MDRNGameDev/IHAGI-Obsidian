import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareDocs, type DocSet } from "../src/linking/linker.ts";
import { lineDiff } from "../src/linking/diff.ts";

const F = "Games/Starfall";

function game(): DocSet {
  return new Map([
    ["characters/WREN.md", "---\ntype: character\nname: Wren\naliases: [The New Keeper]\nlink-names: [Wren, The New Keeper]\n---\n# Starfall - Wren\n\n## Story\nWren meets Old Hollis. Hollis lies. Old Hollis again.\n"],
    ["characters/HOLLIS.md", "---\ntype: character\nname: Hollis\naliases: [Old Hollis]\n---\n# Starfall - Hollis\n\n## Relationships\n| Character | Relationship |\n|---|---|\n| Wren | Apprentice |\n"],
    ["locations/LAMP_ROCK.md", "---\ntype: location\nname: Lamp Rock\n---\n# Starfall - Lamp Rock\n"],
    ["STORY.md", "# Starfall - Story\n\n## Act 1\nA wren sings. Wren wakes on Lamp Rock. Wren again.\n\n## Act 2\nWren returns. See [[MECHANICS]] and `Wren` in code.\n\n```\nWren in a fence\n```\n"],
    ["MECHANICS.md", "# Starfall - Mechanics\n"],
  ]);
}

test("links first mention per section, case-sensitive, longest name first", () => {
  const out = prepareDocs(game(), F);
  const story = out.get("STORY.md")!;
  assert.match(story, /A wren sings\. \[\[Games\/Starfall\/characters\/WREN\|Wren\]\] wakes on \[\[Games\/Starfall\/locations\/LAMP_ROCK\|Lamp Rock\]\]\. Wren again\./);
  assert.match(story, /## Act 2\n\[\[Games\/Starfall\/characters\/WREN\|Wren\]\] returns/);
  assert.match(story, /\[\[Games\/Starfall\/MECHANICS\]\]/, "relative doc links become full vault paths");
  assert.match(story, /`Wren` in code/);
  assert.match(story, /\nWren in a fence\n/);

  const wren = out.get("characters/WREN.md")!;
  assert.match(wren, /meets \[\[Games\/Starfall\/characters\/HOLLIS\|Old Hollis\]\]\. Hollis lies\. Old Hollis again\./);
  assert.ok(!wren.includes("WREN|Wren"), "a doc never links to itself");
  assert.ok(wren.startsWith("---\ntype: character"), "frontmatter untouched");
});

test("links inside tables escape the pipe", () => {
  const hollis = prepareDocs(game(), F).get("characters/HOLLIS.md")!;
  assert.match(hollis, /\| \[\[Games\/Starfall\/characters\/WREN\\\|Wren\]\] \| Apprentice \|/);
});

test("running twice changes nothing", () => {
  const once = prepareDocs(game(), F);
  const twice = prepareDocs(once, F);
  for (const [p, md] of once) assert.equal(twice.get(p), md, p);
});

test("diff marks added and removed lines", () => {
  const d = lineDiff("a\nb\nc", "a\nB\nc");
  assert.deepEqual(d.map((l) => l.type), ["same", "del", "add", "same"]);
});

import { parseFrontmatter, setProps } from "../src/linking/frontmatter.ts";

test("setProps adds, replaces and creates frontmatter", () => {
  const a = setProps("# Starfall - GDD\n", { game: "Starfall", cover: "[[Games/Starfall/cover.png]]" });
  assert.equal(parseFrontmatter(a).data.cover, "[[Games/Starfall/cover.png]]");
  assert.ok(a.endsWith("# Starfall - GDD\n"));
  const b = setProps("---\nstatus: draft\ncover:\n  - old.png\n---\n# T\n", { cover: "[[new.png]]" });
  assert.deepEqual(parseFrontmatter(b).data, { status: "draft", cover: "[[new.png]]" });
  assert.equal(setProps(b, { cover: "[[new.png]]" }), b, "idempotent");
});
