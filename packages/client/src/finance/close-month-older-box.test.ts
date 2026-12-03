/**
 * Closing a month from an app on session minor 53 on a box of the minor before (the bank link added an optional body to
 * `finance.periodsClose`, which took none before): without the owner's confirmation the app sends no body at all, so
 * the older box's input check, which refuses any body there, takes the call as it did before. With the confirmation the
 * body goes along, as only a box at minor 53 asks for it.
 */
import { api, NoBody } from '@whombat/core/contracts';
import { apiOperationInput } from '@whombat/protocol/session';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '../http/client';
import { createFakeSession } from '../session/fake-session';
import type { ApplianceSession } from '../session/types';

const live: ApplianceSession[] = [];
afterEach(() => {
  for (const s of live.splice(0)) s.close();
});

/** The minor before's endpoint: closing a month took no body. */
const close52 = { ...api.finance.periodsClose, body: NoBody };

function box() {
  const inputs: unknown[] = [];
  const { session } = createFakeSession({
    account: { id: 'acc_mara', name: 'Mara' },
    sendsNewer: true,
    handle: async (_op, input) => {
      inputs.push(input);
      return { status: 500, body: { error: { code: 'internal', message: 'not answered here' } } };
    },
    session: { deadlineMs: 100, backoff: { initialMs: 2, maxMs: 5 } },
  });
  live.push(session);
  return { client: createClient({ session, validateResponses: false }), inputs };
}

const params = { burrow: 'burrow-hq', administrationId: 'fad_0000000000000000000001', period: '2026-11' };

describe('closing a month on a box of the minor before', () => {
  it('sends no body without the confirmation, which the older box accepts', async () => {
    const { client, inputs } = box();
    await client.finance.periodsClose({ params }).catch(() => {});
    expect(inputs).toHaveLength(1);
    expect((inputs[0] as { body?: unknown }).body).toBeUndefined();
    expect(apiOperationInput(close52).safeParse(inputs[0]).success).toBe(true);
  });

  it('sends the confirmation when the owner gave it', async () => {
    const { client, inputs } = box();
    await client.finance.periodsClose({ params, body: { evenIfLinkBehind: true } }).catch(() => {});
    expect((inputs[0] as { body?: unknown }).body).toEqual({ evenIfLinkBehind: true });
    expect(apiOperationInput(api.finance.periodsClose).safeParse(inputs[0]).success).toBe(true);
  });
});
