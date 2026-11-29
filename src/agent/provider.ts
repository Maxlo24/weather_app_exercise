import { z } from 'zod';
import type { ProviderConnection, ProviderModel, ProviderProfile } from '../shared/types';

export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface ProviderTool { type: 'function'; function: { name: string; description?: string; parameters: Record<string, unknown> } }
const completionSchema = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable().optional(), tool_calls: z.array(z.object({ id: z.string().min(1), type: z.literal('function'), function: z.object({ name: z.string().min(1), arguments: z.string().max(20000) }) })).max(8).optional() }) })).min(1) });

function providerBaseURL(baseURL: string): URL {
  let url: URL; try { url = new URL(baseURL.trim()); } catch { throw new Error('Enter a valid provider base URL.'); }
  if (url.username || url.password || url.search || url.hash) throw new Error('Provider URLs must not contain credentials, query strings, or fragments.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Use HTTPS for remote providers. HTTP is allowed only for localhost.');
  let path = url.pathname.replace(/\/+$/, '');
  const explicitEndpoint = /\/(chat\/completions|models)$/.test(path);
  path = path.replace(/\/(chat\/completions|models)$/, '');
  if (!path && !explicitEndpoint) path = '/v1';
  url.pathname = path; return url;
}
export function providerEndpoint(baseURL: string): string { const url = providerBaseURL(baseURL); url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`; return url.toString(); }
export function modelsEndpoint(baseURL: string): string { const url = providerBaseURL(baseURL); url.pathname = `${url.pathname.replace(/\/$/, '')}/models`; return url.toString(); }
export function redactError(error: unknown, secrets: string[] = []): string {
  let message = error instanceof Error ? error.message : 'Something went wrong. Please retry.';
  for (const secret of secrets) if (secret) message = message.split(secret).join('[redacted]');
  return message.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/sk-[\w-]{8,}/g, '[redacted]').slice(0, 700);
}
const modelListSchema = z.object({ data: z.array(z.object({
  id: z.string().trim().min(1).max(150), name: z.string().max(500).nullable().optional(), capabilities: z.unknown().optional()
})).max(10000) });
const capabilitiesSchema = z.object({ completion_chat: z.boolean().optional(), function_calling: z.boolean().optional() });

export async function listProviderModels(connection: Pick<ProviderConnection, 'baseURL' | 'apiKey'>, options: { fetch?: typeof fetch } = {}): Promise<ProviderModel[]> {
  const endpoint = modelsEndpoint(connection.baseURL);
  if (!connection.apiKey && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname)) throw new Error('Enter an API key before loading models.');
  try {
    const response = await (options.fetch ?? fetch)(endpoint, {
      method: 'GET', headers: { Accept: 'application/json', ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}) },
      signal: AbortSignal.timeout(15000), redirect: 'error'
    });
    if (response.status === 401 || response.status === 403) throw new Error('Provider authentication failed. Check the URL, API key, and account permissions.');
    if (response.status === 404 || response.status === 405 || response.status === 501) throw new Error('This provider does not expose a model list at this URL. Check the base URL or enter a model ID manually.');
    if (response.status === 429) throw new Error('Provider rate limit reached. Please wait before loading models again.');
    if (!response.ok) throw new Error(`Could not load models (HTTP ${response.status}). Check the URL or retry later.`);
    const parsed = modelListSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error('The provider returned an invalid model list. Enter a model ID manually or check API compatibility.');
    if (!parsed.data.data.length) throw new Error('Connected, but no models are available to this API key. Check your account permissions.');
    const models = new Map<string, ProviderModel>();
    for (const entry of parsed.data.data) {
      if (models.has(entry.id)) continue;
      const capabilities = capabilitiesSchema.safeParse(entry.capabilities);
      models.set(entry.id, { id: entry.id, ...(entry.name ? { name: entry.name } : {}),
        ...(capabilities.success && capabilities.data.completion_chat !== undefined ? { supportsChat: capabilities.data.completion_chat } : {}),
        ...(capabilities.success && capabilities.data.function_calling !== undefined ? { supportsTools: capabilities.data.function_calling } : {}) });
    }
    return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) throw new Error('Loading models timed out. Check your connection and retry.');
    if (error instanceof TypeError) throw new Error('Cannot reach the provider. Check your internet connection and base URL.');
    if (error instanceof SyntaxError) throw new Error('The provider returned an invalid model list. Check the base URL or enter a model ID manually.');
    throw new Error(redactError(error, [connection.apiKey ?? '']));
  }
}
export async function requestCompletion(profile: ProviderProfile, messages: ChatMessage[], tools: ProviderTool[], signal?: AbortSignal, options: { fetch?: typeof fetch; forceTool?: boolean } = {}): Promise<ChatMessage> {
  signal?.throwIfAborted();
  const endpoint = providerEndpoint(profile.baseURL);
  if (!profile.model.trim()) throw new Error('Choose a model in Settings.');
  if (!profile.apiKey && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname)) throw new Error('Add an API key for this provider in Settings.');
  try {
    const response = await (options.fetch ?? fetch)(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(profile.apiKey ? { Authorization: `Bearer ${profile.apiKey}` } : {}) },
      body: JSON.stringify({ model: profile.model, messages, tools, tool_choice: options.forceTool ? 'required' : 'auto', parallel_tool_calls: false, ...(profile.type === 'mistral' ? { max_tokens: 1200 } : {}) }),
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(45000)]), redirect: 'error'
    });
    if (response.status === 401 || response.status === 403) throw new Error('Provider authentication failed. Check your API key and model access in Settings.');
    if (response.status === 404) throw new Error('Provider endpoint or model was not found. Check the base URL and model ID in Settings.');
    if (response.status === 429) throw new Error('Provider rate limit or quota reached. Please wait or check your account.');
    if (!response.ok) throw new Error(`Provider request failed (HTTP ${response.status}). Check model/tool-calling compatibility in Settings.`);
    const parsed = completionSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error('Provider returned an invalid chat-completions response. Choose a compatible tool-calling model.');
    return { role: 'assistant', content: parsed.data.choices[0].message.content ?? null, tool_calls: parsed.data.choices[0].message.tool_calls };
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) throw new Error('Provider request timed out. Please retry.');
    if (error instanceof TypeError) throw new Error('Cannot reach the provider. Check your internet connection and base URL.');
    throw new Error(redactError(error, [profile.apiKey ?? '']));
  }
}
export async function testProvider(profile: ProviderProfile, options: { fetch?: typeof fetch } = {}): Promise<string> {
  const reply = await requestCompletion(profile, [{ role: 'user', content: 'Call connection_check with ok=true. Do not write prose.' }], [{ type: 'function', function: { name: 'connection_check', description: 'Verify tool calling without side effects.', parameters: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } } }], undefined, { ...options, forceTool: true });
  const call = reply.tool_calls?.[0];
  if (call?.function.name !== 'connection_check') throw new Error('Connected, but the model did not use tool calling. Choose a tool-capable model.');
  let args: unknown; try { args = JSON.parse(call.function.arguments); } catch { throw new Error('Connected, but the model returned invalid tool arguments.'); }
  if (!z.object({ ok: z.literal(true) }).safeParse(args).success) throw new Error('Connected, but tool calling returned an invalid result.');
  return 'Connected. Authentication, model access, and tool calling work.';
}
