import { readFileSync } from 'node:fs';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';

describe('the SESSION_PROTOCOL line in the contracts', () => {
  // The release build finds what the box speaks in the server bundle with this pattern (appliance/release/build); a
  // constant's name in place of a number leaves it nothing to read and the release stops.
  it('is written with plain numbers, as the release build reads it', () => {
    const source = readFileSync(
      new URL('../../../../packages/protocol/src/session/version.ts', import.meta.url),
      'utf8',
    );
    const lines =
      source.match(/SESSION_PROTOCOL: ProtocolVersion = \{ major: [0-9]+, minor: [0-9]+ \}/g) ?? [];
    expect(lines).toEqual([
      `SESSION_PROTOCOL: ProtocolVersion = { major: ${SESSION_PROTOCOL.major}, minor: ${SESSION_PROTOCOL.minor} }`,
    ]);
  });
});
