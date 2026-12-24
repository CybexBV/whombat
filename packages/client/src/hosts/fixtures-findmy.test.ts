/** Find My on the fixture Mac: a read that takes a moment, then the made-up people. */
import { HostFindMy } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { createHostsFixtures } from './fixtures';
import { FIND_MY_FIXTURE_READ_MS, FIND_MY_PEOPLE } from './fixtures-findmy';
import { MAC_SERVER } from './fixtures-mac';

const NOW = Date.parse('2026-11-22T12:00:00Z');

function studio() {
  let now = NOW;
  const fx = createHostsFixtures(NOW, { mac: { listed: true, clock: () => now } });
  const call = (method: string, rest: string) =>
    fx.handle({ method, path: `/servers/${MAC_SERVER}/find-my${rest}`, query: {}, body: {} });
  const read = () => HostFindMy.parse(call('GET', '')?.body);
  const refresh = () => HostFindMy.parse(call('POST', '/refresh')?.body);
  const later = (ms: number) => {
    now += ms;
  };
  return { read, refresh, later };
}

describe('Find My on the fixture Mac', () => {
  it('has read nothing, reads for a moment, then shows its made-up people', () => {
    const { read, refresh, later } = studio();
    expect(read()).toMatchObject({ reading: false, readAt: null, people: [] });
    expect(refresh().reading).toBe(true);
    later(FIND_MY_FIXTURE_READ_MS);
    const s = read();
    expect(s.reading).toBe(false);
    expect(s.readAt).not.toBeNull();
    expect(s.people.map((p) => p.name)).toEqual(FIND_MY_PEOPLE.map((p) => p.name));
    expect(s.people.filter((p) => !p.place)).toHaveLength(1);
  });
});
