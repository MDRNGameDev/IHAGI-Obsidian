import { test } from "node:test";
import assert from "node:assert/strict";
import { coverEmbed, setCoverEmbed } from "../src/linking/frontmatter.ts";

const GDD = `---\ngame: "Ashen Reach"\ncover: "[[Games/Ashen Reach/cover.png]]"\n---\n# Ashen Reach - Game Design Document\n\n[O] question you skipped\n\n## 1. Overview\ntext\n`;

test("cover image shows under the GDD title", () => {
  const out = setCoverEmbed(GDD, "[[Games/Ashen Reach/cover.png]]");
  assert.match(out, /# Ashen Reach - Game Design Document\n\n<!-- ihagi:cover -->\n!\[\[Games\/Ashen Reach\/cover\.png\|Cover art\]\]\n<!-- \/ihagi:cover -->\n\n\[O\]/);
});

test("setting the same cover twice changes nothing", () => {
  const once = setCoverEmbed(GDD, "[[Games/Ashen Reach/cover.png]]");
  assert.equal(setCoverEmbed(once, "[[Games/Ashen Reach/cover.png]]"), once);
});

test("a new cover replaces the old one", () => {
  const out = setCoverEmbed(setCoverEmbed(GDD, "[[a/cover.png]]"), "[[a/cover.jpg]]");
  assert.equal(out.match(/<!-- ihagi:cover -->/g)?.length, 1);
  assert.ok(out.includes("![[a/cover.jpg|Cover art]]") && !out.includes("cover.png|"));
});

test("removing the cover restores the doc", () => {
  assert.equal(setCoverEmbed(setCoverEmbed(GDD, "[[a/cover.png]]"), null), GDD);
});

test("URL covers become markdown images; other values are ignored", () => {
  assert.equal(coverEmbed("https://x.com/a.png"), "![Cover art](https://x.com/a.png)");
  assert.equal(coverEmbed("not a link"), null);
  assert.equal(setCoverEmbed("# T\n\nx\n", "not a link"), "# T\n\nx\n");
});
