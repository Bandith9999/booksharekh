// Provider-neutral contract. Every adapter in this folder implements it.
//
// AIRequest {
//   agent: string                     registry name, for logs and the mock provider
//   systemPrompt: string
//   messages: [{ role: 'user'|'assistant', content: string }]
//   model: string                     provider model id, already validated by the router
//   maxOutputTokens?: number          includes reasoning/thinking tokens on providers that count them
//   temperature?: number              sent only to providers/models that accept it
//   effort?: 'low'|'medium'|'high'    reasoning depth hint; ignored where unsupported
//   responseSchema?: object           JSON Schema; the response is parsed and validated against it
//   images?: [{ mimeType, data }]     base64 images sent with the first user message (receipt reading)
//   metadata?: object                 never sent to a provider
// }
//
// AIResponse {
//   provider: string, model: string  model = what actually served the request
//   content: string, structuredOutput?: unknown,
//   usage: { inputTokens: number, outputTokens: number }, finishReason: string
// }
//
// Adapter shape: { name, keyName, modelPattern, generate(env, request), checkModel(env, model) }
// Adapters throw AIError (./errors.js) and never switch provider or model on their own.

// Index of the message that carries req.images (the first user message).
export const firstUser = req => (req.images?.length ? req.messages.findIndex(m => m.role === 'user') : -1);

export function makeResponse({ provider, model, content, structuredOutput, inputTokens = 0, outputTokens = 0, finishReason = 'stop' }) {
  return { provider, model, content, structuredOutput, usage: { inputTokens, outputTokens }, finishReason };
}
