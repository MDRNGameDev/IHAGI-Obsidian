import type { AuthSession, PendingSignIn, ProUsage, ProviderSettings } from "@ihagi/core";

export interface PluginSettings extends ProviderSettings {
  projectsFolder: string;
  minQuestions: number;
  /** Pro: the last usage numbers from the server, shown in the settings. Null until signed in. */
  proUsage: ProUsage | null;
  /** Pro: the signed-in account. Saved with the plugin's settings so sign-in survives restarts. */
  proAuth: AuthSession | null;
  /** Pro: a sign-in started in the browser and not finished yet */
  pendingSignIn: PendingSignIn | null;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  plan: "free",
  freeMode: "static",
  provider: "anthropic",
  apiKeys: {},
  models: {},
  baseUrls: {},
  fastSummaries: true,
  projectsFolder: "Games",
  minQuestions: 4,
  proUsage: null,
  proAuth: null,
  pendingSignIn: null,
};

/** Settings saved by earlier builds: one Claude key and model, maybe no freeMode. */
export function migrateSettings(loaded: unknown): PluginSettings {
  const saved = (loaded ?? {}) as Partial<PluginSettings> & { apiKey?: string; model?: string };
  // Saved before the static interview existed: a saved key means they were using the AI.
  if (saved.freeMode === undefined && saved.apiKey) saved.freeMode = "ai";
  if (saved.apiKey !== undefined || saved.model !== undefined) {
    saved.apiKeys = { ...(saved.apiKeys ?? {}) };
    saved.models = { ...(saved.models ?? {}) };
    if (saved.apiKey && !saved.apiKeys.anthropic) saved.apiKeys.anthropic = saved.apiKey;
    if (saved.model && !saved.models.anthropic) saved.models.anthropic = saved.model;
    delete saved.apiKey;
    delete saved.model;
  }
  const s: PluginSettings = Object.assign({}, DEFAULT_SETTINGS, saved);
  // Fresh objects so DEFAULT_SETTINGS is never mutated
  s.apiKeys = { ...(saved.apiKeys ?? {}) };
  s.models = { ...(saved.models ?? {}) };
  s.baseUrls = { ...(saved.baseUrls ?? {}) };
  return s;
}
