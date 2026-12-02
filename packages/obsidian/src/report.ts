// "Report an issue": opens a pre-filled bug report with the details we need to reproduce it.
// Only versions and settings names are included: never keys, sign-in tokens or anything from the vault.

import { apiVersion, Platform } from "obsidian";
import type { PluginSettings } from "./settings";

/** The plugin's GitHub repo: Report an issue opens a new issue here (email if this is ever empty). */
export const GITHUB_REPO = "MDRNGameDev/IHAGI-Obsidian";
export const SUPPORT_EMAIL = "themoderngamedev@gmail.com";
export const DOCS_URL = "https://www.ihaveagameidea.com/docs/";

function device(): string {
  const os = Platform.isMacOS ? "macOS" : Platform.isWin ? "Windows" : Platform.isLinux ? "Linux" : Platform.isIosApp ? "iOS" : Platform.isAndroidApp ? "Android" : "unknown OS";
  return `${os}, ${Platform.isMobile ? "mobile" : "desktop"}`;
}

/** Plain-text details to paste into a report. */
export function issueDetails(version: string, s: PluginSettings): string {
  const plan = s.plan === "pro" ? "Pro" : s.freeMode === "ai" ? `Free, AI interview (${s.provider})` : "Free, static interview";
  return [`Plugin: ${version}`, `Obsidian: ${apiVersion}`, `Device: ${device()}`, `Plan: ${plan}`].join("\n");
}

/** Where the Report button goes: a new GitHub issue when the repo is set, otherwise an email. */
export function issueUrl(version: string, s: PluginSettings): string {
  const body = [
    "What happened?",
    "",
    "",
    "What did you expect to happen?",
    "",
    "",
    "Steps to reproduce:",
    "1. ",
    "",
    "---",
    issueDetails(version, s),
  ].join("\n");
  if (GITHUB_REPO) return `https://github.com/${GITHUB_REPO}/issues/new?body=${encodeURIComponent(body)}`;
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`I Have a Game Idea ${version}: issue`)}&body=${encodeURIComponent(body)}`;
}
