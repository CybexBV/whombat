/**
 * Lightweight wire schemas for connections carried in runner dispatches so runner and digger code do not pull in the
 * full connection catalog definitions or i18n copy.
 */
import { z } from 'zod';
import { Handle } from './common.js';

/** Longest label for a connection. */
export const CONNECTION_LABEL_MAX = 80;

/** A connection's handle (same rules as a burrow or agent handle). */
export const ConnectionHandle = Handle;
export type ConnectionHandle = z.infer<typeof ConnectionHandle>;

/** Whether agents may read only or manage a connection. */
export const CONNECTION_ACCESS_LEVELS = ['read', 'manage'] as const;
export const ConnectionAccessLevel = z.enum(CONNECTION_ACCESS_LEVELS);
export type ConnectionAccessLevel = z.infer<typeof ConnectionAccessLevel>;

/** A catalog id as a payload carries it: any slug, so entries a client's catalog lacks still parse. */
export const CatalogIdText = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/);

/** A catalog connection's operational state. */
export const CATALOG_CONNECTION_STATES = ['active', 'needs_reauth', 'error'] as const;
export const CatalogConnectionState = z.enum(CATALOG_CONNECTION_STATES);
export type CatalogConnectionState = z.infer<typeof CatalogConnectionState>;

/** Connection summary passed to an agent turn (never includes field values or secrets). */
export const DispatchConnection = z.object({
  handle: ConnectionHandle,
  catalogId: CatalogIdText,
  /** The entry's name (“Home Assistant”). */
  name: z.string().max(40),
  label: z.string().max(CONNECTION_LABEL_MAX),
  status: CatalogConnectionState,
  access: ConnectionAccessLevel.optional(),
});
export type DispatchConnection = z.infer<typeof DispatchConnection>;
