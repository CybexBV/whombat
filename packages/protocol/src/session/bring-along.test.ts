import { canonicalJson, sha256Bytes } from '@whombat/core/audit';
import { describe, expect, it } from 'vitest';
import { base64urlEncode } from '../bytes.js';
import { passkeyBringChallengeBase64url } from './passkeys.js';

const yes = {
  ticket: `bt_${'Qm4vT1xk9sW'.repeat(4).slice(0, 43)}`,
  endpoint: '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL',
  box: '12D3KooWGwPp8iwadWUKPn9XMcjVik7cNhyJe5XT1krQhNS6qs1w',
  connections: ['con_unifi-protect', 'con_esphome'],
};

describe('the yes that lets a Whombat’s logins come along', () => {
  it('covers the ticket, the device, the box and each connection', () => {
    const expected = base64urlEncode(sha256Bytes(canonicalJson({ purpose: 'whombat-home-bring/1', ...yes })));
    expect(passkeyBringChallengeBase64url(yes)).toBe(expected);
    const others = [
      { ...yes, box: yes.endpoint },
      { ...yes, endpoint: yes.box },
      { ...yes, connections: ['con_unifi-protect'] },
      { ...yes, connections: [...yes.connections].reverse() },
      { ...yes, ticket: `bt_${'A'.repeat(43)}` },
    ].map(passkeyBringChallengeBase64url);
    expect(new Set([expected, ...others]).size).toBe(6);
    expect(() => passkeyBringChallengeBase64url({ ...yes, connections: [] })).toThrow();
  });
});
