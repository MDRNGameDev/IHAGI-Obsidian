import { test } from "node:test";
import assert from "node:assert/strict";
import { listSections, sectionAtLine, findSection } from "../src/doc/tree.ts";
import { buildExtract, planExtract } from "../src/doc/extract.ts";
import { contentHash, findBlocks } from "../src/doc/blocks.ts";
import { regenerate, staleBlocks } from "../src/doc/regenerate.ts";
import { prepareDocs, type DocSet } from "../src/linking/linker.ts";

const GDD = `# Starfall - Game Design Document
[O] question you skipped - [A] AI's pick

## 3. World, Story & Characters
### 3.1 Setting & Lore
A floating island.

### 3.3 Characters & Entities
| Name | Role |
|---|---|
| Wren | Protagonist |

#### Wren
**Motivation:** remember how she died.

#### Old Hollis
**Motivation:** rest.

## 4. Level Design & Content
### 4.1 World Structure
One island.
`;

test("tree finds nested sections and the one under the cursor", () => {
  const s = listSections(GDD);
  const chars = s.find((x) => x.title === "3.3 Characters & Entities")!;
  assert.deepEqual(chars.path, ["Starfall - Game Design Document", "3. World, Story & Characters"]);
  const lines = GDD.split("\n");
  const wrenLine = lines.findIndex((l) => l.startsWith("**Motivation:** remember"));
  assert.equal(sectionAtLine(GDD, wrenLine)!.title, "Wren");
  assert.equal(GDD.split("\n").slice(chars.start, chars.end).at(-1), "", "ends before ## 4");
});

test("extract a GDD subsection to a plain-named doc, then a character to characters/", () => {
  const plan = planExtract("GDD.md", GDD, findSection(GDD, "3.3 Characters & Entities")!, new Set(["GDD.md"]));
  assert.equal(plan.childPath, "CHARACTERS.md");
  assert.match(plan.movedBody, /^\| Name/);
  assert.match(plan.movedBody, /\n## Wren\n/, "#### becomes ##");
  const { parent, child } = buildExtract(plan, GDD, "Starfall", { id: plan.childPath, summary: "Two keepers: Wren and Old Hollis." });
  assert.match(child, /^---\ntype: doc\nextracted-from: "\[\[GDD\]\]"\nsection: "3.3"\n---\n# Starfall - Characters & Entities\n/);
  assert.match(parent, /### 3\.3 Characters & Entities\n<!-- ihagi:extract src="CHARACTERS.md" hash="[0-9a-f]{8}" -->\n\*\*Full details:\*\* \[\[CHARACTERS\|Characters & Entities\]\]\n\nTwo keepers/);
  assert.match(parent, /<!-- \/ihagi:extract -->\n\n## 4\. Level Design/);
  assert.ok(!parent.includes("Motivation"), "content moved out");

  const plan2 = planExtract("CHARACTERS.md", child, findSection(child, "Wren")!, new Set(["GDD.md", "CHARACTERS.md"]));
  assert.equal(plan2.childPath, "characters/WREN.md");
  assert.equal(plan2.childType, "character");
  const r2 = buildExtract(plan2, child, "Starfall", { id: plan2.childPath, summary: "The newest ghost keeper.", aliases: ["The New Keeper"] });
  assert.match(r2.child, /type: character\nname: "Wren"\naliases: \["The New Keeper"\]\nlink-names: \["Wren", "The New Keeper"\]/);
});

test("regenerate refreshes changed summaries bottom-up", async () => {
  const p1 = planExtract("GDD.md", GDD, findSection(GDD, "3.3 Characters & Entities")!, new Set());
  const e1 = buildExtract(p1, GDD, "Starfall", { id: "x", summary: "Cast summary v1." });
  const p2 = planExtract("CHARACTERS.md", e1.child, findSection(e1.child, "Wren")!, new Set());
  const e2 = buildExtract(p2, e1.child, "Starfall", { id: "y", summary: "Wren v1." });
  // CHARACTERS.md changed (Wren moved out) after the GDD summary was written -> GDD block is stale.
  let docs: DocSet = new Map([["GDD.md", e1.parent], ["CHARACTERS.md", e2.parent], ["characters/WREN.md", e2.child]]);
  docs = prepareDocs(docs, "Games/Starfall");
  assert.deepEqual(staleBlocks(docs).stale, [{ parent: "GDD.md", child: "CHARACTERS.md" }], "linking doesn't make blocks stale");

  // Edit Wren: her summary in CHARACTERS.md goes stale first, then the GDD's.
  docs.set("characters/WREN.md", docs.get("characters/WREN.md")! + "\nShe can relight the lamp once per night.\n");
  const calls: string[][] = [];
  const out = await regenerate(docs, async (reqs) => {
    calls.push(reqs.map((r) => r.id));
    return reqs.map((r) => ({ id: r.id, summary: `Fresh summary for ${r.id.split("::")[1]}` }));
  });
  assert.deepEqual(calls, [["CHARACTERS.md::characters/WREN.md"], ["GDD.md::CHARACTERS.md"]]);
  assert.deepEqual(staleBlocks(out.docs).stale, []);
  assert.match(out.docs.get("GDD.md")!, /Fresh summary for CHARACTERS\.md/);
  assert.equal(findBlocks(out.docs.get("GDD.md")!)[0].hash, contentHash(out.docs.get("CHARACTERS.md")!));
});

test("an entry extracted straight from the GDD goes in its section's folder", async () => {
  const { planExtract, folderFor } = await import("../src/doc/extract.ts");
  const { findSection } = await import("../src/doc/tree.ts");
  const gdd = [
    "# Harry's Window Washing Co. - Game Design Document", "",
    "## 2. Core Gameplay & Mechanics", "", "### 2.2 Controls & Camera", "", "#### Keyboard", "", "WASD to move.", "",
    "## 3. World, Story & Characters", "", "### 3.3 Characters & Entities", "", "#### Harry", "", "A window washer.", "",
    "#### Penny", "", "His neighbor.", "",
  ].join("\n");
  const harry = planExtract("GDD.md", gdd, findSection(gdd, "Harry")!, new Set());
  assert.equal(harry.childPath, "characters/HARRY.md");
  assert.equal(harry.childType, "character");
  // A section with no entry folder of its own uses its doc name: controls/
  const keys = planExtract("GDD.md", gdd, findSection(gdd, "Keyboard")!, new Set());
  assert.equal(keys.childPath, "controls/KEYBOARD.md");
  // The section itself still extracts to the game root
  assert.equal(planExtract("GDD.md", gdd, findSection(gdd, "3.3 Characters & Entities")!, new Set()).childPath, "CHARACTERS.md");
  // A heading inside an entry's own doc goes in a folder named after it
  const harryDoc = "---\ntype: character\n---\n# Harry\n\n## Backstory\n\nThird generation.\n";
  assert.equal(planExtract("characters/HARRY.md", harryDoc, findSection(harryDoc, "Backstory")!, new Set()).childPath, "characters/harry/BACKSTORY.md");
  // Names that already exist get a number
  assert.equal(planExtract("GDD.md", gdd, findSection(gdd, "Harry")!, new Set(["characters/HARRY.md"])).childPath, "characters/HARRY_2.md");
  assert.equal(folderFor({ extractName: "CONTROLS" } as any), "controls");
});

test("loading lines follow the interview", async () => {
  const { loadingLines } = await import("../src/engine/loading.ts");
  assert.match(loadingLines({})[0], /braindump/);
  assert.ok(loadingLines({ current: "3 World, Story & Characters" }).some((l) => /villain|lore|characters/i.test(l)));
  assert.ok(loadingLines({ current: "5.1 Visual Art Direction" }).some((l) => /palette/i.test(l)));
  assert.ok(loadingLines({ current: "Deepen · HARRY", kind: "deepen", docType: "character" }).some((l) => /backstory/i.test(l)));
  assert.ok(loadingLines({ kind: "update" })[0].includes("change"));
  for (const k of ["1", "2", "3", "4", "5", "6"]) for (const l of loadingLines({ current: `${k} x` })) assert.ok(!l.includes("—") && l.endsWith("…"));
});
