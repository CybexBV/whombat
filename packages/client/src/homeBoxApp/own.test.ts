import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import type { OwnHomeBox } from '../homeBox/v2/boxes';
import { ownHomeBoxOfLinked } from './own';
import { homeBoxHandleOf } from './ownLink';

const FP = HOME_BOX.fingerprint;
const rec = (patch: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
  box: HOME_BOX.key,
  fingerprint: FP,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(FP),
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  joined: '2026-12-09T10:00:00+01:00',
  ...patch,
});

describe('this device’s record of a Home box the account lists', () => {
  it('by its device id first, whatever its address now', () => {
    const own = [rec({ device: 'wb-home-1', host: 'old.whombat.app' })];
    expect(ownHomeBoxOfLinked(own, { device: 'wb-home-1', host: 'new.whombat.app' })?.box).toBe(HOME_BOX.key);
  });
  it('else by its own address, in any case', () => {
    expect(ownHomeBoxOfLinked([rec()], { device: 'wb-home-1', host: 'Linden.Whombat.App' })?.box).toBe(
      HOME_BOX.key,
    );
  });
  it('never a record that names another device, and none without an address or a match', () => {
    expect(
      ownHomeBoxOfLinked([rec({ device: 'wb-other' })], { device: 'wb-home-1', host: 'linden.whombat.app' }),
    ).toBeNull();
    expect(ownHomeBoxOfLinked([rec()], { device: 'wb-home-1', host: null })).toBeNull();
    expect(ownHomeBoxOfLinked([rec()], { device: 'wb-home-1', host: 'cedar.whombat.app' })).toBeNull();
    expect(ownHomeBoxOfLinked([], { device: 'wb-home-1', host: 'linden.whombat.app' })).toBeNull();
  });
});
