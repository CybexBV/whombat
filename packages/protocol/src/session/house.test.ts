import { describe, expect, it } from 'vitest';
import { assistantSetting } from './assistant-settings/index.js';
import { HouseWatchInput, HouseWatchOutput } from './house.js';
import { OPERATION_SAFETY, resendAfterNotFound } from './operation-safety.js';
import { API_OPERATIONS, createOperationAllowlist, SESSION_OPERATIONS } from './operations.js';
import { HOUSE_MINOR, HOUSE_SCENES_MINOR, SESSION_PROTOCOL } from './version.js';

const HOUSE_API_OPS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.act',
  'house.door',
  'house.scenes',
  'house.scene.set',
  'house.scene.remove',
  'house.scene.run',
  'house.forYou.set',
  'house.settings',
  'house.devices',
  'house.setup',
  'house.remove',
  'house.rooms.set',
  'house.devices.set',
  'house.people.set',
] as const;

describe('Whombat House protocol surface (minor 42 and scenes minor 47)', () => {
  it('registers all House API ops and the ephemeral house.watch session op', () => {
    expect(HOUSE_MINOR).toBe(42);
    expect(HOUSE_SCENES_MINOR).toBe(47);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(HOUSE_SCENES_MINOR);

    for (const op of HOUSE_API_OPS) {
      expect(API_OPERATIONS.has(op), op).toBe(true);
    }

    const watch = SESSION_OPERATIONS.get('house.watch');
    expect(watch).toBeDefined();
    expect(watch?.ephemeral).toBe(true);
    expect(watch?.mutating).toBe(true);
    expect(watch?.retry).toBe('never');

    expect(HouseWatchInput.parse({ roomId: 'hrm_keuken' })).toEqual({ roomId: 'hrm_keuken' });
    expect(HouseWatchInput.parse({ roomId: null })).toEqual({ roomId: null });
    expect(HouseWatchOutput.parse({ ok: true, roomId: null })).toEqual({ ok: true, roomId: null });
  });

  it('classifies house scene ops, keeps house.door and house.remove never resent, and uses receipts for house.act and house.scene.run', () => {
    expect(OPERATION_SAFETY['house.act']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.act')).toBe(true);

    expect(OPERATION_SAFETY['house.scenes']).toEqual({ destructive: false, retry: 'safe' });
    expect(OPERATION_SAFETY['house.scene.set']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.scene.set')).toBe(true);
    expect(OPERATION_SAFETY['house.scene.remove']).toEqual({ destructive: true, retry: 'receipt' });
    expect(resendAfterNotFound('house.scene.remove')).toBe(false);
    expect(OPERATION_SAFETY['house.scene.run']).toEqual({ destructive: false, retry: 'receipt' });
    expect(resendAfterNotFound('house.scene.run')).toBe(true);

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
