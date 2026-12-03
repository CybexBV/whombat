import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { HouseWatchInput, HouseWatchOutput } from './house.js';
import { OPERATION_SAFETY, resendAfterNotFound } from './operation-safety.js';
import {
  API_OPERATIONS,
  createOperationAllowlist,
  EXPORT_READ_OPS,
  receiptDigest,
  SECRET_API_OPS,
  SESSION_OPERATIONS,
} from './operations.js';
import { HOUSE_MINOR, HOUSE_PRESENCE_ALERTS_MINOR, SESSION_PROTOCOL } from './version.js';

const HOUSE_API_OPS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.act',
  'house.door',
  'house.forYou.set',
  'house.settings',
  'house.devices',
  'house.setup',
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
  'house.presence',
  'house.presence.set',
  'house.image',
] as const;

describe('Whombat House protocol surface (minor 42)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_PRESENCE_ALERTS_MINOR).toBe(48);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_PRESENCE_ALERTS_MINOR);

    for (const op of HOUSE_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    expect(EXPORT_READ_OPS).toContain('house.image');
    expect(API_OPERATIONS.get('house.image')?.exportable).toBe(true);
    expect(OPERATION_SAFETY['house.presence']).toEqual({ destructive: false, retry: 'safe' });
    expect(SECRET_API_OPS).toContain('house.presence.set');
    const presenceSetSpec = API_OPERATIONS.get('house.presence.set');
    expect(presenceSetSpec?.secret).toBe(true);
    expect(OPERATION_SAFETY['house.presence.set']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.presence.set')).toBe(false);
    // Secret receipt digest ignores presence payload so receipts never leak Home/Away history.
    expect(
      receiptDigest(presenceSetSpec as NonNullable<typeof presenceSetSpec>, {
        params: { burrow: 'home' },
        body: { state: 'home', seenAt: '2026-12-03T10:00:00.000Z' },
      }),
    ).toBe(
      receiptDigest(presenceSetSpec as NonNullable<typeof presenceSetSpec>, {
        params: { burrow: 'home' },
        body: { state: 'away', seenAt: '2026-12-03T11:00:00.000Z' },
      }),
    );
    expect(OPERATION_SAFETY['house.image']).toEqual({ destructive: false, retry: 'safe' });

    const watch = SESSION_OPERATIONS.get('house.watch');
    expect(watch).toBeDefined();
    expect(watch?.ephemeral).toBe(true);
    expect(watch?.mutating).toBe(true);
    expect(watch?.retry).toBe('never');

    expect(HouseWatchInput.parse({ roomId: 'hrm_keuken' })).toEqual({ roomId: 'hrm_keuken' });
    expect(HouseWatchInput.parse({ roomId: null })).toEqual({ roomId: null });
    expect(HouseWatchOutput.parse({ ok: true, roomId: null })).toEqual({ ok: true, roomId: null });
  });

  it('keeps house.door and house.remove never resent while house.act uses receipts', () => {
    expect(OPERATION_SAFETY['house.act']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.act')).toBe(true);

    expect(OPERATION_SAFETY['house.door']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.door')).toBe(false);

    expect(OPERATION_SAFETY['house.remove']).toEqual({ destructive: true, retry: 'never' });
    expect(resendAfterNotFound('house.remove')).toBe(false);

    expect(OPERATION_SAFETY['house.watch']).toEqual({ destructive: false, retry: 'never' });
    expect(resendAfterNotFound('house.watch')).toBe(false);
  });

  it('excludes all House ops from the assistant settings tools and from member allowlist in step 1a', () => {
    const allowlist = createOperationAllowlist();
    for (const op of [...HOUSE_API_OPS, 'house.watch']) {
      expect(assistantSetting(op), op).toEqual({ access: 'none' });
      // Members do not receive House ops yet in step 1a.
      expect(allowlist.resolve(op, { enrolled: true, member: true }).ok, op).toBe(false);
      // Owner enrolled sessions resolve every House op.
      expect(allowlist.resolve(op, { enrolled: true, member: false }).ok, op).toBe(true);
    }
  });
});
