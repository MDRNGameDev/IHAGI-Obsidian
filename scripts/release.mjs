// Release helper.
//
//   node scripts/release.mjs                 sync the root manifest + versions, copy release files to release/
//   node scripts/release.mjs --bump 1.0.1    set a new version everywhere first
//   node scripts/release.mjs --check 1.0.1   (CI) fail unless the tag matches the manifest version
//
// packages/obsidian/manifest.json is the source of truth. Obsidian's directory reads manifest.json
// and versions.json from the repo root, so they're kept in sync here.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = join(root, "packages", "obsidian");
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const write = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const manifestPath = join(plugin, "manifest.json");
const manifest = read(manifestPath);

const check = flag("--check");
if (check !== undefined) {
  if (check !== manifest.version) {
    console.error(`Tag "${check}" doesn't match manifest version "${manifest.version}". Tags must be the exact version, with no "v".`);
    process.exit(1);
  }
  console.log(`Tag matches version ${manifest.version}.`);
}

const bump = flag("--bump");
if (bump !== undefined) {
  if (!/^\d+\.\d+\.\d+$/.test(bump)) {
    console.error(`Versions must look like 1.2.3 (got "${bump}").`);
    process.exit(1);
  }
  manifest.version = bump;
  write(manifestPath, manifest);
  for (const pkg of ["packages/obsidian/package.json", "packages/core/package.json"]) {
    const p = join(root, pkg);
    const j = read(p);
    j.version = bump;
    write(p, j);
  }
  console.log(`Version set to ${bump}.`);
}

// versions.json always maps this version to the manifest's minAppVersion, so raising it is never missed.
const versionsPath = join(plugin, "versions.json");
const versions = existsSync(versionsPath) ? read(versionsPath) : {};
if (versions[manifest.version] !== manifest.minAppVersion) {
  versions[manifest.version] = manifest.minAppVersion;
  write(versionsPath, versions);
}

// Root copies for Obsidian's directory
copyFileSync(manifestPath, join(root, "manifest.json"));
copyFileSync(join(plugin, "versions.json"), join(root, "versions.json"));

// Release files (only if the plugin has been built)
const out = join(root, "release");
if (existsSync(join(plugin, "main.js"))) {
  mkdirSync(out, { recursive: true });
  for (const f of ["main.js", "manifest.json", "styles.css"]) copyFileSync(join(plugin, f), join(out, f));
  console.log(`Release files for ${manifest.version} are in release/: main.js, manifest.json, styles.css`);
} else if (bump === undefined && check === undefined) {
  console.warn("No main.js yet. Run npm run build first.");
}

if (manifest.author === "YOUR NAME" || /\[YOUR NAME\]/.test(readFileSync(join(root, "LICENSE"), "utf8"))) {
  console.warn('Reminder: fill in your name in packages/obsidian/manifest.json ("author") and LICENSE before submitting.');
}
