import { describe, expect, it } from 'vitest';
import { devRelayToken } from './registration';

describe('the development relay token', () => {
  it('names the device in FCM token characters', () => {
    expect(devRelayToken('BE2A.250530.026 F3/x', 'whombat')).toBe('dev-relay:BE2A.250530.026_F3_x');
  });

  it('gives Whombat Home a token of its own on the same phone', () => {
    const home = devRelayToken('BE2A.250530.026 F3/x', 'home');
    expect(home).not.toBe(devRelayToken('BE2A.250530.026 F3/x', 'whombat'));
    expect(home.startsWith('dev-relay:')).toBe(true);
    expect(home).toMatch(/^[\w.:-]+$/);
  });
});
