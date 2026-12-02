import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMerge, unlinkDoc } from "../src/doc/merge.ts";
import { buildExtract, planExtract } from "../src/doc/extract.ts";
import { listSections } from "../src/doc/tree.ts";
import { GameProject } from "../src/engine/project.ts";
import { MemoryStorage } from "../src/engine/storage.ts";

const GDD = `# Ashen Reach - GDD

## 3. World, Story & Characters
### 3.3 Characters & Entities
Intro line.

#### Kael Varn
The last lantern-bearer.

#### Ivo
A tinker.

## 4. Level Design & Content
Six districts.
`;

test("merging an extracted section puts the same text back where it was", () => {
  const section = listSections(GDD).find((s) => s.title === "3.3 Characters & Entities")!;
  const plan = planExtract("GDD.md", GDD, section, new Set(["GDD.md"]));
  const { parent, child } = buildExtract(plan, GDD, "Ashen Reach", { id: plan.childPath, summary: "Kael and Ivo." });
  assert.match(child, /^---[\s\S]*---\n# Ashen Reach - Characters & Entities\n\nIntro line\.\n\n## Kael Varn/);
  const merged = buildMerge(parent, plan.childPath, child);
  assert.equal(merged, GDD);
});

test("links to the merged doc become plain text; other links stay", () => {
  const md = "See [[characters/KAEL_VARN|Kael]], [[Games/Ashen Reach/characters/KAEL_VARN]] and [[characters/IVO|Ivo]].";
  assert.equal(unlinkDoc(md, "characters/KAEL_VARN.md", "Games/Ashen Reach", "Kael Varn"), "See Kael, Kael Varn and [[characters/IVO|Ivo]].");
});

test("prepareMerge: parent gets the text back, the doc is removed, grandchildren point at the parent", async () => {
  const storage = new MemoryStorage();
  const F = "Games/Ashen Reach";
  storage.files.set(`${F}/GDD.md`, "# Ashen Reach - GDD\n\n### 3.3 Characters & Entities\n<!-- ihagi:extract src=\"CHARACTERS.md\" hash=\"0\" -->\n**Full details:** [[CHARACTERS|Characters & Entities]]\n\nThe cast.\n<!-- /ihagi:extract -->\n\n### 3.4 Other\nMore.\n");
  storage.files.set(`${F}/CHARACTERS.md`, "---\ntype: doc\nextracted-from: \"[[GDD]]\"\n---\n# Ashen Reach - Characters & Entities\n\n## Kael Varn\n<!-- ihagi:extract src=\"characters/KAEL_VARN.md\" hash=\"0\" -->\n**Full details:** [[characters/KAEL_VARN|Kael Varn]]\n\nBearer.\n<!-- /ihagi:extract -->\n");
  storage.files.set(`${F}/characters/KAEL_VARN.md`, "---\ntype: character\nname: \"Kael Varn\"\nextracted-from: \"[[CHARACTERS]]\"\n---\n# Ashen Reach - Kael Varn\n\nSee [[CHARACTERS|the cast]].\n");
  const project = new GameProject(storage, F);
  const { parentPath, changes } = await project.prepareMerge("CHARACTERS.md");
  assert.equal(parentPath, "GDD.md");
  const gdd = changes.find((c) => c.path === "GDD.md")!.after;
  assert.match(gdd, /### 3\.3 Characters & Entities\n#### Kael Varn\n<!-- ihagi:extract src="characters\/KAEL_VARN\.md"/);
  assert.match(gdd, /<!-- \/ihagi:extract -->\n\n### 3\.4 Other/);
  assert.doesNotMatch(gdd, /src="CHARACTERS\.md"/);
  const kael = changes.find((c) => c.path === "characters/KAEL_VARN.md")!.after;
  assert.match(kael, /extracted-from: "\[\[(Games\/Ashen Reach\/)?GDD\]\]"/);
  assert.match(kael, /See the cast\./);
  assert.ok(changes.find((c) => c.path === "CHARACTERS.md")?.removed);
  await project.apply(changes);
  assert.equal(storage.files.has(`${F}/CHARACTERS.md`), false);
});
