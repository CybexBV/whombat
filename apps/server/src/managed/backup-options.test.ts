/**
 * Bringing a Whombat back from a copy at Whombat Link (offsite-copy.md): what the backup service is asked and what the
 * app reads back. Pure.
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/errors';
import { adoptBody, adoptedFrom, linkCopiesOf } from './backup-options';

const SPACE = 'lbr_abcdefghijklmnop0123456789';

describe('the account’s copies at Whombat Link', () => {
  it('lists them as the service says, and none while Link Backup is off or from a service from before', () => {
    const copy = { id: SPACE, name: 'Home', own: false, bytes: 7, lastCopyAt: '2026-12-08T03:00:00Z' };
    expect(linkCopiesOf({ status: 200, body: { copies: [copy], readOnly: true } })).toEqual({
      copies: [copy],
      readOnly: true,
    });
    for (const status of [404, 409]) expect(linkCopiesOf({ status, body: null }).copies).toEqual([]);
    expect(() => linkCopiesOf({ status: 503, body: { error: { message: 'x' } } })).toThrow(ApiError);
    expect(() => linkCopiesOf({ status: 200, body: { copies: [{ ...copy, id: 'nas' }] } })).toThrow(ApiError);
  });

  it('asks to join the chosen copy with the kit, and reads it back as the second place', () => {
    expect(adoptBody({ k: 1 }, { linkSpace: SPACE })).toEqual({ material: { k: 1 }, linkSpace: SPACE });
    expect(adoptBody({ k: 1 }, { replace: true })).toEqual({ material: { k: 1 }, replace: true });
    expect(adoptedFrom('link')).toEqual({ from: 'offsite' });
    expect(adoptedFrom('main')).toEqual({ from: 'main' });
    expect(adoptedFrom(undefined)).toEqual({});
  });
});
