import { describe, expect, it } from 'vitest';
import { pushFromCode } from './push';

describe('pushFromCode', () => {
  it('matches the code control puts on a push (the same vector as control’s test)', () => {
    expect(pushFromCode('fcm-token-0123456789abcdef', 'wb-test-box-0001')).toBe('gzrQKpY9BK36_PB_nhZoqV');
  });

  it('differs per Whombat and per phone', () => {
    const a = pushFromCode('fcm-token-0123456789abcdef', 'wb-test-box-0001');
    expect(pushFromCode('fcm-token-0123456789abcdef', 'wb-test-box-0002')).not.toBe(a);
    expect(pushFromCode('apns-token-fedcba9876543210', 'wb-test-box-0001')).not.toBe(a);
  });
});
