import { EMPTY_HOUSE_PERMISSIONS, type HouseMemberPermissions } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { HOUSE_MEMBERS_MINOR, HOUSE_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { createHouseFixtureWorld } from './fixtures';
import { createHouseHouseholdFixtureWorld } from './fixturesHousehold';
import { houseAvailable, houseReadable, houseShown } from './index';
import {
  addHouseStartTile,
  formatHouseMemberPermissions,
  houseMemberForYouHint,
  houseMemberNotShared,
  houseOwnerName,
  houseStartOptions,
  houseStartTiles,
  sameHouseMemberPermissions,
  setHouseMemberPermission,
} from './members';

const BASE = 'http://fixtures.local/api/v1/burrows/thuis';
const perms = (p: Partial<HouseMemberPermissions>): HouseMemberPermissions => ({
  ...EMPTY_HOUSE_PERMISSIONS,
  ...p,
});
const room = (slug: string) => ({ kind: 'room' as const, roomId: `hrm_${slug}` });

function household(viewer: 'owner' | 'member' = 'owner') {
  const base = createHouseFixtureWorld({ kind: 'seeded' });
  return createHouseHouseholdFixtureWorld({ viewer }, (req) => base.handle(req));
}

async function call(world: ReturnType<typeof household>, path: string, init?: RequestInit) {
  const res = await world.handle(
    new Request(`${BASE}${path}`, { ...init, headers: { 'content-type': 'application/json' } }),
  );
  if (!res) throw new Error(`missing response for ${path}`);
  return res;
}

describe('House members', () => {
  it('words a member’s row from their permissions, in English and Dutch', () => {
    const anna = perms({ see: true, use: true, doors: true, alerts: true });
    expect(formatHouseMemberPermissions(anna)).toBe('See · Use · Doors · Alerts');
    expect(formatHouseMemberPermissions(anna, 'nl')).toBe('Zien · Bedienen · Deuren · Waarschuwingen');
    expect(formatHouseMemberPermissions(perms({}))).toBe('Doesn’t see House');
    // Anything without See stays hidden, as the box stores it.
    expect(formatHouseMemberPermissions(perms({ use: true }))).toBe('Doesn’t see House');
  });

  it('switches permissions the way the box stores them', () => {
    const anna = perms({ see: true, use: true, doors: true });
    expect(setHouseMemberPermission(anna, 'see', false)).toEqual(EMPTY_HOUSE_PERMISSIONS);
    expect(setHouseMemberPermission(perms({}), 'technical', true)).toEqual(
      perms({ see: true, technical: true }),
    );
    expect(setHouseMemberPermission(anna, 'doors', false)).toEqual(perms({ see: true, use: true }));
    expect(setHouseMemberPermission(perms({}), 'see', true)).toEqual(perms({ see: true }));
    expect(sameHouseMemberPermissions(anna, { ...anna })).toBe(true);
    expect(sameHouseMemberPermissions(anna, perms({ see: true }))).toBe(false);
  });

  it('adds a starting tile at most once and stops at eight', () => {
    const one = addHouseStartTile([], room('keuken'));
    expect(addHouseStartTile(one, room('keuken'))).toEqual(one);
    const eight = Array.from({ length: 8 }, (_, i) => room(`r${i}`));
    expect(addHouseStartTile(eight, room('keuken'))).toHaveLength(8);
  });

  it('names a member’s starting tiles from the overview and leaves the picked ones out of what can be added', async () => {
    const world = household();
    const overview = api.house.overview.response.parse(await (await call(world, '/house/overview')).json());
    const tiles = houseStartTiles([room('chill'), room('missing')], overview, []);
    expect(tiles.map((t) => [t.name, t.kind])).toEqual([
      ['Chillruimte', 'room'],
      [null, 'room'],
    ]);
    const options = houseStartOptions([room('chill')], overview, []);
    expect(options.some((o) => o.name === 'Chillruimte')).toBe(false);
    expect(options.some((o) => o.name === 'Keuken')).toBe(true);
  });

  it('says who picked a member’s tiles and who hasn’t shared House', () => {
    expect(
      houseOwnerName([
        { role: 'member', shortName: 'Anna' },
        { role: 'owner', shortName: 'Sam' },
      ]),
    ).toBe('Sam');
    expect(houseOwnerName(undefined)).toBeNull();
    expect(houseMemberForYouHint('Sam')).toContain('Sam');
    expect(houseMemberForYouHint(null)).not.toContain('{');
    expect(houseMemberNotShared('Sam', 'nl')).toContain('Sam');
    expect(houseMemberNotShared(null)).not.toContain('{');
  });

  it('lets a member read House from the members’ minor, and keeps setting it up the owner’s', () => {
    const { major } = SESSION_PROTOCOL;
    const before = { major, minor: HOUSE_MEMBERS_MINOR - 1 };
    const at = { major, minor: HOUSE_MEMBERS_MINOR };
    expect(houseReadable({ protocol: before, owner: false })).toBe(false);
    expect(houseReadable({ protocol: at, owner: false })).toBe(true);
    expect(houseReadable({ protocol: { major, minor: HOUSE_MINOR }, owner: true })).toBe(true);
    expect(houseShown({ protocol: at, owner: false, exists: true })).toBe(true);
    expect(houseShown({ protocol: at, owner: false, exists: false })).toBe(false);
    expect(houseAvailable({ protocol: at, owner: false })).toBe(false);
  });
});

describe('House household fixture', () => {
  it('lists the members in House settings and stores what the owner changes', async () => {
    const world = household();
    const settings = api.house.settings.response.parse(await (await call(world, '/house/settings')).json());
    expect(settings.members?.map((m) => m.name)).toEqual(['Anna', 'Mara', 'Tijn', 'Noor']);
    const res = await call(world, '/house/permissions', {
      method: 'PUT',
      body: JSON.stringify({ principalId: 'prn_mara', permissions: perms({ use: true }), defaultForYou: [] }),
    });
    expect(res.status).toBe(200);
    const again = api.house.settings.response.parse(await (await call(world, '/house/settings')).json());
    // Without See nothing else stays.
    expect(again.members?.find((m) => m.principalId === 'prn_mara')?.permissions).toEqual(
      EMPTY_HOUSE_PERMISSIONS,
    );
  });

  it('shows a member only what their permissions allow, and refuses the owner’s screens', async () => {
    const world = household('member');
    const overview = api.house.overview.response.parse(await (await call(world, '/house/overview')).json());
    expect(overview.doors).not.toBeNull();
    expect(overview.technical).toBeNull();
    expect(overview.forYou).toHaveLength(4);
    expect((await call(world, '/house/settings')).status).toBe(404);
    expect((await call(world, '/house/inventory')).status).toBe(404);
  });
});
