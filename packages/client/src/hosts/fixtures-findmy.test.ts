/** Find My on the fixture Mac: a read that takes a moment, the made-up people and the exact picture. */
import {
  FIND_MY_FOLLOW_MS,
  HostFindMy,
  HostFindMyFollow,
  HostFindMyFollowMap,
  HostFindMyPicture,
} from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { createHostsFixtures } from './fixtures';
import { FIND_MY_FIXTURE_READ_MS, FIND_MY_PEOPLE } from './fixtures-findmy';
import { MAC_SERVER, type MacScenario } from './fixtures-mac';

const NOW = Date.parse('2026-11-22T12:00:00Z');

function studio(scenario?: MacScenario) {
  let now = NOW;
  const fx = createHostsFixtures(NOW, {
    mac: { listed: true, clock: () => now, ...(scenario ? { scenario } : {}) },
  });
  const call = (method: string, rest: string, query: Record<string, string> = {}, body = {}) =>
    fx.handle({ method, path: `/servers/${MAC_SERVER}/find-my${rest}`, query, body });
  const read = () => HostFindMy.parse(call('GET', '')?.body);
  const refresh = () => HostFindMy.parse(call('POST', '/refresh')?.body);
  const later = (ms: number) => {
    now += ms;
  };
  return { call, read, refresh, later };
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

  it('takes the exact picture of a person with a place, and refuses one without', () => {
    const { call, refresh, later } = studio();
    refresh();
    later(FIND_MY_FIXTURE_READ_MS);
    const ilse = 'b6b64347cde5';
    const asked = HostFindMy.parse(call('POST', '/exact', {}, { person: ilse })?.body);
    expect(asked.exact).toMatchObject({ person: ilse, state: 'taking' });
    expect(call('GET', '/picture', { person: ilse })?.status).toBe(404);
    later(FIND_MY_FIXTURE_READ_MS);
    const ready = HostFindMy.parse(call('GET', '')?.body);
    expect(ready.exact).toMatchObject({ person: ilse, state: 'ready' });
    const picture = HostFindMyPicture.parse(call('GET', '/picture', { person: ilse })?.body);
    expect(picture).toMatchObject({ person: ilse, format: 'png', takenAt: ready.exact?.takenAt });
    const sem = HostFindMy.parse(call('POST', '/exact', {}, { person: '9c651d225f5b' })?.body);
    expect(sem.exact).toMatchObject({ state: 'failed', problem: { code: 'not_found' } });
    expect(call('POST', '/exact', {}, { person: 'Ilse' })?.status).toBe(400);
  });

  it('follows someone through its made-up streets when the world allows it, and stops by itself', () => {
    const viewer = 'viewer_test';
    const ruben = 'ec426f0b76f2';
    const off = studio();
    off.refresh();
    off.later(FIND_MY_FIXTURE_READ_MS);
    expect(off.read().follow).toBe('off');
    expect(off.call('POST', '/follow', {}, { person: ruben, viewer })?.status).toBe(409);

    const { call, refresh, later } = studio('follow');
    refresh();
    later(FIND_MY_FIXTURE_READ_MS);
    const now = () => HostFindMyFollow.parse(call('GET', '/follow', { viewer })?.body);
    expect(HostFindMyFollow.parse(call('POST', '/follow', {}, { person: ruben, viewer })?.body).state).toBe(
      'opening',
    );
    later(FIND_MY_FIXTURE_READ_MS + 1000);
    const first = now();
    expect(first).toMatchObject({ state: 'following', person: { name: 'Ruben Visser' }, news: { count: 0 } });
    expect(HostFindMyFollowMap.parse(call('GET', '/follow/map', { viewer, n: '1' })?.body).person).toBe(
      ruben,
    );
    later(60_000);
    expect(now().news.count).toBe(3);
    expect(now().row?.address).not.toBe(first.row?.address);
    later(FIND_MY_FOLLOW_MS);
    expect(now()).toMatchObject({ state: 'ended', end: { code: 'time' }, map: null });
    call('POST', '/follow/stop', {}, { viewer });
    expect(now().state).toBe('none');
  });
});
