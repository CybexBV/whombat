/**
 * Session handler for Whombat Home's single shared request (`homeBox.call`, docs/decisions/home.md).
 */
import type { HomeBoxCallInput } from '@whombat/protocol/session';
import { ApiError } from '../lib/errors';
import type { SessionOpContext } from '../managed/dispatcher';

export const HOME_BOX_SESSION_HANDLERS = {
  'homeBox.call': async (c: SessionOpContext, input: HomeBoxCallInput) => {
    if (!c.homeBox) throw new ApiError('not_implemented', 'Whombat Home isn’t available here.');
    return c.homeBox.handleCall(c.principal, input, {
      sessionId: c.session?.sessionId ?? null,
    });
  },
} as const;
