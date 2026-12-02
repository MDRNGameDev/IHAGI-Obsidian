// One adapter for every provider that speaks OpenAI's Chat Completions format:
// OpenAI, Google Gemini (compatible endpoint), OpenRouter, Ollama, LM Studio and others.
//
// The engine talks in content blocks (text / tool_use / tool_result). This file converts
// those to OpenAI messages + tool calls on the way out, and back again on the way in.

import { ProviderError, type AIProvider, type ChatRequest, type ChatResponse, type ContentBlock, type HttpClient, type Message, type ToolUseBlock } from "./types";

export interface OpenAICompatOptions {
  label: string;
  /** Base URL without a trailing slash, e.g. https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Runs on the user's computer (changes the error messages) */
  local?: boolean;
  tokensParam?: "max_tokens" | "max_completion_tokens";
  extraHeaders?: Record<string, string>;
}

type OAIMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OAIToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface OAIToolCall { id: string; type: "function"; function: { name: string; arguments: string } }

/** Content blocks → OpenAI messages. Exported for tests. */
export function toOpenAIMessages(system: string, messages: Message[]): OAIMessage[] {
  const out: OAIMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push(m.role === "user" ? { role: "user", content: m.content } : { role: "assistant", content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n\n");
      const calls: OAIToolCall[] = m.content
        .filter((b): b is ToolUseBlock => b.type === "tool_use")
        .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push(calls.length ? { role: "assistant", content: text || null, tool_calls: calls } : { role: "assistant", content: text });
    } else {
      // Tool results must come straight after the assistant message that called them, so they go first.
      for (const b of m.content) {
        if (b.type === "tool_result") {
          out.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.is_error ? `Error: ${b.content}` : b.content });
        }
      }
      const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n\n");
      if (text) out.push({ role: "user", content: text });
    }
  }
  return out;
}

const STOP: Record<string, string> = { tool_calls: "tool_use", function_call: "tool_use", length: "max_tokens", stop: "end_turn", content_filter: "refusal" };

/** What an OpenAI-compatible API sends back. Any field can be missing. */
interface OAIReplyMessage {
  content?: string | { text?: string }[] | null;
  tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string | Record<string, unknown> } }[];
}
interface OAIReply {
  error?: string | { message?: string };
  choices?: { message?: OAIReplyMessage; finish_reason?: string }[];
}

/** An OpenAI response message → content blocks. Exported for tests. */
export function fromOpenAIMessage(msg: OAIReplyMessage | undefined, finishReason: string | undefined, label: string): ChatResponse {
  const content: ContentBlock[] = [];
  const text = typeof msg?.content === "string" ? msg.content : Array.isArray(msg?.content) ? msg.content.map((p) => p?.text ?? "").join("") : "";
  if (text.trim()) content.push({ type: "text", text });
  const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
  calls.forEach((c, i) => {
    const name = c?.function?.name;
    if (!name) return;
    const raw = c.function?.arguments;
    let input: Record<string, unknown> = {};
    if (raw && typeof raw === "object") input = raw;
    else if (typeof raw === "string" && raw.trim()) {
      try {
        input = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new ProviderError(`${label} sent a tool call the plugin couldn't read. Try again, or pick a stronger model.`);
      }
    }
    content.push({ type: "tool_use", id: c.id || `call_${Date.now().toString(36)}_${i}`, name, input });
  });
  const hasCalls = content.some((b) => b.type === "tool_use");
  return { content, stopReason: hasCalls ? "tool_use" : STOP[finishReason ?? "stop"] ?? "end_turn" };
}

export class OpenAICompatProvider implements AIProvider {
  readonly label: string;
  constructor(private http: HttpClient, private o: OpenAICompatOptions) {
    this.label = o.label;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const { o } = this;
    if (!o.baseUrl) throw new ProviderError(`Add the API address for ${o.label} in the plugin settings.`);
    if (!o.model) throw new ProviderError(`Pick a model for ${o.label} in the plugin settings.`);
    const headers: Record<string, string> = { "content-type": "application/json", ...(o.extraHeaders ?? {}) };
    if (o.apiKey) headers.authorization = `Bearer ${o.apiKey}`;
    const body: Record<string, unknown> = {
      model: o.model,
      messages: toOpenAIMessages(req.system, req.messages),
      [o.tokensParam ?? "max_tokens"]: req.maxTokens ?? 8000,
    };
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      body.tool_choice = req.forceTool ? { type: "function", function: { name: req.forceTool } } : "auto";
    }

    let res;
    try {
      res = await this.http.postJson(`${o.baseUrl}/chat/completions`, headers, body);
    } catch (e) {
      throw new ProviderError(o.local
        ? `Couldn't reach ${o.label} at ${o.baseUrl}. Make sure it's running, then try again.`
        : `Couldn't reach ${o.label}. Check your internet connection. (${(e as Error).message})`);
    }
    const reply = res.json as OAIReply | undefined;
    const err = reply?.error;
    const detail = typeof err === "string" ? err : err?.message;
    if (res.status === 401 || res.status === 403) throw new ProviderError(`Your ${o.label} API key was rejected. Check it in the plugin settings.`);
    if (res.status === 404) throw new ProviderError(`${o.label} couldn't find the model "${o.model}". Pick another in the plugin settings.${detail ? ` (${detail})` : ""}`);
    if (res.status === 429) throw new ProviderError(`${o.label} is rate limiting or your credit has run out.${detail ? ` (${detail})` : ""}`);
    if (res.status >= 400) {
      const tools = /tool|function/i.test(detail ?? "") ? " This model may not support tool calling, which the interview needs. Pick another model." : "";
      throw new ProviderError(`${o.label} error ${res.status}${detail ? `: ${detail}` : ""}.${tools}`);
    }
    const choice = reply?.choices?.[0];
    if (!choice) throw new ProviderError(`${o.label} sent an empty reply.${detail ? ` (${detail})` : ""}`);
    return fromOpenAIMessage(choice.message, choice.finish_reason, o.label);
  }
}
