/**
 * Lazy entry point for bringing Whombat connections along to Whombat Home so the server never loads
 * `@whombat/home-api/v2` schemas at startup unless a client actually invokes `homeBox.call` with a `bring.*` call.
 */
import type { HomeBoxCallInput } from '@whombat/protocol/session';
import type { SessionOpContext } from '../managed/dispatcher';

/** The three bring-along calls a Whombat answers in `homeBox.call`. */
export const HOME_BRING_CALLS: ReadonlySet<string> = new Set([
  'bring.candidates',
  'bring.begin',
  'bring.handOver',
]);

export async function answerHomeBringCall(c: SessionOpContext, input: HomeBoxCallInput) {
  const { answerHomeBring } = await import('./ops');
  return answerHomeBring(c.services, c.trust, c.principal, c.session, input);
}
