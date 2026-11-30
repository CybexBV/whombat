/**
 * Route-related dispatch context schemas shared by `DispatchContext`: AI gateway routing, gateway fallback metadata,
 * local/custom model endpoints and web-search keys.
 */
import { z } from 'zod';
import { GatewayKind, GatewayName, GatewayProvider, GatewayRefusalCode } from '../domain/gateway.js';
import { LOCAL_MODEL_KEY_MAX, LOCAL_MODEL_URL_MAX } from '../domain/local-model.js';
import { ModelId } from '../domain/models.js';
import { WEB_SEARCH_KEY_MAX, WebSearchProvider } from '../domain/web-search.js';
import { ConnectionId } from '../ids.js';

/**
 * AI gateway route metadata attached to `DispatchContext.gateway` when a turn routes through the burrow's AI gateway.
 * Null when the turn runs on the agent's own sign-in.
 */
export const GatewayDispatchContext = z.object({
  v: z.literal(1),
  provider: GatewayProvider,
  connectionId: ConnectionId,
  name: GatewayName,
  kind: GatewayKind,
});
export type GatewayDispatchContext = z.infer<typeof GatewayDispatchContext>;

/**
 * Metadata when the server moved a gateway turn onto the person's own subscription because the gateway was missing or
 * unreachable. Absent or null when no fallback happened.
 */
export const GatewayFallbackContext = z.object({
  from: GatewayProvider,
  code: GatewayRefusalCode.optional(),
  name: GatewayName.optional(),
});
export type GatewayFallbackContext = z.infer<typeof GatewayFallbackContext>;

/** Local or custom OpenAI-compatible model endpoint metadata attached to `DispatchContext.localModel`. */
export const LocalModelDispatchContext = z.object({
  v: z.literal(1),
  baseUrl: z.string().min(1).max(LOCAL_MODEL_URL_MAX),
  model: ModelId,
  /** The burrow's configured Custom AI model default, kept apart from per-turn overrides for fallback retries. */
  defaultModel: ModelId.optional(),
  apiKey: z.string().min(1).max(LOCAL_MODEL_KEY_MAX).nullable(),
});
export type LocalModelDispatchContext = z.infer<typeof LocalModelDispatchContext>;

/** Brave web-search key metadata attached to `DispatchContext.webSearch` for a person's own turns. */
export const WebSearchDispatchContext = z.object({
  v: z.literal(1),
  provider: WebSearchProvider,
  apiKey: z.string().min(1).max(WEB_SEARCH_KEY_MAX),
});
export type WebSearchDispatchContext = z.infer<typeof WebSearchDispatchContext>;
