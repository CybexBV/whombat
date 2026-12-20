/**
 * Lazy entry points for Home Assistant handover operations so the server never loads `@whombat/home-api/v2` schemas
 * during startup unless a client actually invokes `homeBox.call` or `homeBox.haFiles`.
 */
import type { HomeBoxCallInput, HomeBoxHaFilesInput } from '@whombat/protocol/session';
import type { SessionOpContext } from '../managed/dispatcher';
import type { SessionPrincipal } from '../managed/trust';
import type { Services } from '../services';
import type { HaHandoverOptions } from './ha-handover';

/** The two calls a Whombat still answers in `homeBox.call`. */
export const HA_HANDOVER_CALLS: ReadonlySet<string> = new Set(['ha.candidates', 'ha.handOver']);

export const HA_HANDOVER_SESSION_HANDLERS = {
  'homeBox.call': async (c: SessionOpContext, input: HomeBoxCallInput) => {
    const { answerHaHandOver } = await import('./ops');
    return answerHaHandOver(c.services, c.principal, input);
  },
} as const;

/** Lazily loads and runs the Home Assistant folder zip export for `homeBox.haFiles`. */
export async function haFolderExport(
  services: Services,
  principal: SessionPrincipal,
  input: HomeBoxHaFilesInput,
  options: HaHandoverOptions & { signal?: AbortSignal } = {},
): Promise<{ zip: Uint8Array; name: string }> {
  const { haFolderExport: run } = await import('./ops');
  return run(services, principal, input, options);
}
