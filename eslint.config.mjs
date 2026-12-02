import tsparser from "@typescript-eslint/parser";
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
    globalIgnores(["**/node_modules", "**/main.js", "release", "server", "scripts", "**/test/**"]),
    ...obsidianmd.configs.recommended,
    {
        files: ["packages/**/*.ts"],
        languageOptions: {
            parser: tsparser,
            parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
        },
    },
]);