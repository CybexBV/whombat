import { describe, expect, it } from 'vitest';
import { GoogleApiError } from '../connectors/types';
import { ApiError } from '../lib/errors';
import { loggedError } from './log';

describe('what Finance logs of an error', () => {
  it('keeps its kind and code, never its message', () => {
    const read = loggedError(
      new TypeError('Invoice 2027-001 of Acme Supplies B.V.: € 121,00 is not a number'),
    );
    expect(read).toEqual({ name: 'TypeError', code: null });
    expect(JSON.stringify(read)).not.toContain('Acme');

    const refused = loggedError(
      new ApiError('conflict', 'NL91ABNA0417164300 is closed', { details: { code: 'period_closed' } }),
    );
    expect(refused).toEqual({ name: 'ApiError', code: 'period_closed' });
    expect(loggedError(new ApiError('not_found', 'Supplier Acme is gone'))).toEqual({
      name: 'ApiError',
      code: 'not_found',
    });

    const db = Object.assign(new Error('duplicate key value (invoice)=(2027-001)'), { code: '23505' });
    expect(loggedError(db)).toEqual({ name: 'Error', code: '23505' });
    expect(loggedError('Acme Supplies B.V. owes € 121,00')).toEqual({ name: 'string', code: null });
  });

  it('says what Google answered a mailbox call, without its message', () => {
    const busy = loggedError(
      new GoogleApiError(429, 'User-rate limit exceeded for acme@example.com', 'rate_limited'),
    );
    expect(busy).toEqual({ name: 'GoogleApiError', code: null, status: 429, reason: 'rate_limited' });
    expect(JSON.stringify(busy)).not.toContain('acme');
    const limit = { cause: 'rateLimitExceeded', retryAt: new Date('2026-12-03T16:15:00Z') };
    expect(loggedError(new GoogleApiError(403, 'For acme@example.com', 'rate_limited', null, limit))).toEqual(
      {
        name: 'GoogleApiError',
        code: null,
        status: 403,
        reason: 'rate_limited',
        cause: 'rateLimitExceeded',
        retryAt: '2026-12-03T16:15:00.000Z',
      },
    );
  });
});
