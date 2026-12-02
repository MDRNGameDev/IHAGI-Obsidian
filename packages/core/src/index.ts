// @ihagi/core — everything platform-free. Each platform (Obsidian, Notion, Hermes) supplies a Storage,
// an HttpClient and a UI that renders PanelState, then uses these.

export * from "./spec";
export * from "./ai/types";
export * from "./ai/providers";
export * from "./ai/usage";
export { loadingLines } from "./engine/loading";
export * from "./auth/supabase";
export { OpenAICompatProvider, toOpenAIMessages, fromOpenAIMessage, type OpenAICompatOptions } from "./ai/openai-compat";
export { buildSystemPrompt, type PromptOptions, type SessionKind } from "./ai/prompt";
export { summarizeWithAI } from "./ai/summarize";
export * from "./ai/scripted";
export * from "./doc/tree";
export * from "./doc/blocks";
export * from "./doc/extract";
export * from "./doc/merge";
export * from "./doc/regenerate";
export * from "./linking/frontmatter";
export * from "./linking/linker";
export * from "./linking/diff";
export * from "./linking/consistency";
export * from "./engine/storage";
export * from "./engine/types";
export * from "./engine/project";
export * from "./engine/session";
