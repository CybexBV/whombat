/**
 * Parity model routes and route chooser for Digger:
 * - Anthropic API key (`@anthropic-ai/sdk`)
 * - OpenAI API key (`openai` Responses API)
 * - Chat Completions over `fetch` (local models and OpenAI-compatible endpoints)
 * - ChatGPT subscription (`chatgpt.com/backend-api/codex` with shared `auth.lock` refresh)
 * - AI gateway ChatGPT form (`/ai-gateway/codex/v1/responses`) and route chooser
 */
export * from './anthropic/index.js';
export * from './chat-completions/index.js';
export * from './chatgpt/index.js';
export * from './gateway/index.js';
export * from './openai/index.js';
export * from './shared/errors.js';
export * from './shared/rate-limits.js';
export * from './shared/sse.js';
export * from './shared/transforms.js';
