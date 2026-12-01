// Lets tests import .md files as text, like the esbuild text loader does in the real build
// (both for ES modules and for tsx's CommonJS output).
import Module, { register } from "node:module";
import { readFileSync } from "node:fs";
register("./md-hooks.mjs", import.meta.url);
Module._extensions[".md"] = (m, filename) => {
  m.exports = { __esModule: true, default: readFileSync(filename, "utf8") };
};
