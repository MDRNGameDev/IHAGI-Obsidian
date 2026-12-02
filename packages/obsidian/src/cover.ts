// Cover art and the games gallery. Binary files and frontmatter edits use Obsidian's own APIs.

import { App, normalizePath, TFile, TFolder } from "obsidian";
import { IMAGE_EXT, setCoverEmbed } from "@ihagi/core";
import { ensureFolders } from "./platform";

function coverFile(app: App, folder: string): TFile | null {
  const root = app.vault.getAbstractFileByPath(folder);
  if (!(root instanceof TFolder)) return null;
  return (root.children.find((c) => c instanceof TFile && c.basename === "cover" && IMAGE_EXT.includes(c.extension.toLowerCase())) as TFile) ?? null;
}

/** Point GDD.md's cover at an image ([[link]] or URL) and show it under the title, or remove both with null. No GDD yet: picked up when it's written. */
export async function setCoverLink(app: App, folder: string, title: string, link: string | null): Promise<void> {
  const gdd = app.vault.getAbstractFileByPath(normalizePath(`${folder}/GDD.md`));
  if (!(gdd instanceof TFile)) return;
  await app.fileManager.processFrontMatter(gdd, (fm: Record<string, unknown>) => {
    fm.game = title;
    if (link) fm.cover = link;
    else delete fm.cover;
  });
  // Show the picture itself in the GDD, not only the property link.
  await app.vault.process(gdd, (md) => setCoverEmbed(md, link));
}

/** Save an image as the game's cover.<ext> and point GDD.md at it. */
export async function setCoverFromData(app: App, folder: string, title: string, data: ArrayBuffer, ext: string): Promise<void> {
  ext = ext.toLowerCase().replace(/^\./, "");
  const old = coverFile(app, folder);
  const path = normalizePath(`${folder}/cover.${ext}`);
  if (old && old.path === path) await app.vault.modifyBinary(old, data);
  else {
    if (old) await app.fileManager.trashFile(old);
    await ensureFolders(app, path);
    await app.vault.createBinary(path, data);
  }
  await setCoverLink(app, folder, title, `[[${path}]]`);
}

export async function removeCover(app: App, folder: string, title: string): Promise<void> {
  const f = coverFile(app, folder);
  if (f) await app.fileManager.trashFile(f);
  await setCoverLink(app, folder, title, null);
}

/** Steam header capsule shape (460×215), as Bases wants it: height ÷ width. */
const CAPSULE_RATIO = 0.47;

/** A Bases file showing every game's GDD.md as a card with its cover. */
export async function ensureGallery(app: App, projectsFolder: string): Promise<TFile> {
  const root = normalizePath(projectsFolder);
  const path = `${root}/Games.base`;
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) {
    // Older galleries were made without a ratio: give them the landscape capsule shape once.
    await app.vault.process(existing, (yaml) =>
      /imageAspectRatio:/.test(yaml) ? yaml : yaml.replace(/^([ \t]*)image: cover[ \t]*$/m, `$1image: cover\n$1imageAspectRatio: ${CAPSULE_RATIO}`),
    );
    return existing;
  }
  if (!app.vault.getAbstractFileByPath(root)) await app.vault.createFolder(root);
  const yaml = [
    "filters:",
    "  and:",
    `    - file.inFolder(${JSON.stringify(root)})`,
    '    - file.basename == "GDD"',
    "views:",
    "  - type: cards",
    "    name: Games",
    "    image: cover",
    `    imageAspectRatio: ${CAPSULE_RATIO}`,
    "    order:",
    "      - game",
    "",
  ].join("\n");
  return app.vault.create(path, yaml);
}
