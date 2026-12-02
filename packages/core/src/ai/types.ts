// Provider-neutral AI types. Messages use the common "content blocks" shape
// (text / tool_use / tool_result); each provider converts to and from its own API.

export interface TextBlock { type: "text"; text: string }
export interface ToolUseBlock { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
export interface ToolResultBlock { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  role: "user" | "assistant";
  content: string | ContentBlock[];
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ChatRequest {
  system: string;
  messages: Message[];
  tools: ToolDef[];
  maxTokens?: number;
  /** Force this tool to be called (for one-shot structured answers). */
  forceTool?: string;
}

export interface ChatResponse {
  content: ContentBlock[];
  /** "end_turn", "tool_use", "max_tokens"… */
  stopReason: string;
}

/** Any model behind one interface: Claude, OpenAI-compatible providers, or the static script. */
export interface AIProvider {
  readonly label: string;
  chat(req: ChatRequest): Promise<ChatResponse>;
}

export class ProviderError extends Error {}

/**
 * The only network primitive the core needs. Each platform supplies one:
 * Obsidian wraps requestUrl (no CORS issues, works on mobile); Node, Hermes or Notion workers wrap fetch.
 */
export interface HttpClient {
  postJson(url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; json: unknown }>;
  /** Optional: used to load a provider's model list */
  getJson?(url: string, headers: Record<string, string>): Promise<{ status: number; json: unknown }>;
}
