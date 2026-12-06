import { OperationError } from '@whombat/client/session';
import { describe, expect, it } from 'vitest';
import {
  deviceKind,
  lettersShown,
  POLL_HOME_MS,
  POLL_MS,
  POLL_TOUCHED_MS,
  pollDelay,
  relockDue,
  screenDeviceLabel,
  screenRemoved,
  showsHome,
} from './model';

const IPAD =
  'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

describe('a device as a screen', () => {
  it('calls itself what it is, and shows in Settings as “iPad · Safari”', () => {
    expect(deviceKind(IPAD, true)).toBe('tablet');
    expect(deviceKind(MAC, false)).toBe('computer');
    expect(screenDeviceLabel(IPAD, true)).toBe('Safari on iPad');
    expect(screenDeviceLabel(MAC)).toBe('Chrome on Mac');
    expect(lettersShown('KTRMWP')).toBe('KTR·MWP');
  });

  it('asks every 10 s, every 3 s for two minutes after a touch', () => {
    expect(pollDelay(1_000_000, null)).toBe(POLL_MS);
    expect(pollDelay(1_000_000, 1_000_000 - 60_000)).toBe(POLL_TOUCHED_MS);
    expect(pollDelay(1_000_000, 1_000_000 - 121_000)).toBe(POLL_MS);
    // A Home box's widgets keep it asking often, touched or not.
    expect(pollDelay(1_000_000, null, true)).toBe(POLL_HOME_MS);
    expect(showsHome([{ kind: 'clock' }, { kind: 'homebox' }])).toBe(true);
    expect(showsHome([{ kind: 'server' }])).toBe(false);
  });

  it('locks itself two minutes after the last touch while unlocked', () => {
    expect(relockDue(200_000, null, null)).toBe(false);
    expect(relockDue(200_000, 150_000, 100_000)).toBe(false);
    expect(relockDue(270_000, 150_000, 100_000)).toBe(true);
  });

  it('knows when it isn’t a screen any more', () => {
    expect(screenRemoved(new OperationError('screen.state', 403, 'revoked', 'Revoked.'))).toBe(true);
    expect(screenRemoved(new OperationError('screen.state', 404, 'unknown_op', 'No.'))).toBe(true);
    expect(screenRemoved(new OperationError('screen.state', 503, 'unavailable', 'Later.'))).toBe(false);
    expect(screenRemoved(new Error('lost'))).toBe(false);
  });
});
