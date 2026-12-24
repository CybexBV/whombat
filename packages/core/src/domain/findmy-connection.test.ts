/**
 * Find My as a connection of its own (docs/archive/implementation/macos/findmy-connection.md): its catalog entry and check, a
 * select's own choices, how often it reads in the background, and its signed event.
 */
import { describe, expect, it } from 'vitest';
import {
  CATALOG_CONNECTABLE,
  catalogEntry,
  defaultToolTier,
  fieldProblem,
  fieldsFor,
  fieldsProblems,
  isAgentConnection,
  resolveBaseUrl,
} from './connections-catalog.js';
import {
  FIND_MY_FOLLOW_MODES,
  FIND_MY_LISTENED_MS,
  FindMyPeopleArgs,
  FindMyPlaceChanged,
  findMyBackgroundMinutes,
  findMyFollowMode,
  HOST_FIND_MY_FRESH_MS,
} from './hosts-findmy.js';

const findmy = () => {
  const e = catalogEntry('findmy');
  if (!e) throw new Error('no findmy entry');
  return e;
};

describe('the Find My entry', () => {
  it('is connectable, signs in with nothing and has no address of its own', () => {
    const e = findmy();
    expect(CATALOG_CONNECTABLE.some((x) => x.id === 'findmy')).toBe(true);
    expect(isAgentConnection(e)).toBe(true);
    expect(e.signIn.map((m) => m.kind)).toEqual(['none']);
    expect(e.baseUrl).toBe('whombat-hosts:');
    expect(e.check).toEqual({ kind: 'mac' });
    expect(e.request).toBeNull();
    // Not a web address: nothing is ever sent there.
    expect(resolveBaseUrl(e, {})).toBeNull();
  });

  it('asks which Mac, and how often to read in the background, Off by default', () => {
    const e = findmy();
    expect(fieldsFor(e, 'none').map((f) => [f.id, f.kind])).toEqual([
      ['mac', 'select'],
      ['background', 'select'],
    ]);
    const [mac, background] = fieldsFor(e, 'none');
    expect(mac).toMatchObject({ label: 'Mac', fromService: true, required: true });
    expect(mac?.options).toBeUndefined();
    expect(background?.default).toBe('off');
    expect(background?.options?.map((o) => o.value)).toEqual(['off', '5', '15', '30', '60']);
  });

  it('never asks about Follow when connecting: it is off, and changed later', () => {
    const e = findmy();
    const follow = e.fields.find((f) => f.id === 'follow');
    expect(follow).toMatchObject({ default: 'off', later: { minor: expect.any(Number) } });
    expect(follow?.options?.map((o) => o.value)).toEqual([...FIND_MY_FOLLOW_MODES]);
    const problems = (fields: Record<string, string>) =>
      fieldsProblems(e, 'none', { mac: 'studio', background: 'off', ...fields });
    expect(problems({})).toEqual({});
    expect(problems({ follow: 'locked' })).toEqual({});
    expect(Object.keys(problems({ follow: 'always' }))).toEqual(['follow']);
    expect([undefined, null, 'always', 'locked'].map(findMyFollowMode)).toEqual([
      'off',
      'off',
      'off',
      'locked',
    ]);
  });

  it('has three tools that read: where people are, where they were on a day, and a one-time watch', () => {
    const tools = findmy().tools;
    expect(tools.map((t) => [t.name, t.access])).toEqual([
      ['findmy_people', 'read'],
      ['findmy_timeline', 'read'],
      ['findmy_watch', 'read'],
    ]);
    expect(tools.map((t) => defaultToolTier(t.access))).toEqual(['can', 'can', 'can']);
    const timeline = tools[1];
    expect(timeline?.inputSchema).toMatchObject({
      type: 'object',
      properties: { person: { type: 'string' }, date: { type: 'string' } },
      additionalProperties: false,
    });
    expect(timeline?.inputSchema.required).toBeUndefined();
    expect(tools[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { person: { type: 'string' } },
    });
    expect(FindMyPeopleArgs.safeParse({}).success).toBe(true);
    expect(FindMyPeopleArgs.parse({ person: ' Mara ' })).toEqual({ person: 'Mara' });
    expect(FindMyPeopleArgs.safeParse({ person: '' }).success).toBe(false);
    expect(FindMyPeopleArgs.safeParse({ person: 'Mara', lat: 1 }).success).toBe(false);
  });

  it('refuses a background value that isn’t one of its choices, and lets the Mac be filled in', () => {
    const e = findmy();
    expect(fieldsProblems(e, 'none', {})).toEqual({});
    expect(fieldsProblems(e, 'none', { mac: 'studio', background: '15' })).toEqual({});
    expect(Object.keys(fieldsProblems(e, 'none', { background: '10' }))).toEqual(['background']);
  });
});

describe('a select’s own choices', () => {
  const choices = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ];
  const field = { id: 'pick', label: 'Pick', kind: 'select', required: true, options: choices } as const;

  it('accepts only its choices', () => {
    expect(fieldProblem(field, 'a')).toBeNull();
    expect(fieldProblem(field, ' b ')).toBeNull();
    expect(fieldProblem(field, 'c')).toBe('Pick one of the choices for Pick.');
    expect(fieldProblem(field, '')).toBe('Pick is needed.');
  });
});

describe('the contract around it', () => {
  it('reads in the background as often as chosen, and at least every 15 minutes while listened to', () => {
    expect(['off', '5', '15', '30', '60', '10', undefined].map(findMyBackgroundMinutes)).toEqual([
      null,
      5,
      15,
      30,
      60,
      null,
      null,
    ]);
    expect(FIND_MY_LISTENED_MS).toBeGreaterThan(HOST_FIND_MY_FRESH_MS);
  });

  it('signs a change of place with names and place words only', () => {
    const change = {
      connectionId: 'con_findmy01',
      person: '0123456789ab',
      name: 'Mara Visser',
      from: 'Lelystad',
      to: 'Home',
    };
    expect(FindMyPlaceChanged.parse(change)).toEqual(change);
    expect(FindMyPlaceChanged.safeParse({ ...change, from: null, to: null }).success).toBe(true);
    expect(FindMyPlaceChanged.safeParse({ ...change, person: 'Mara' }).success).toBe(false);
    expect(FindMyPlaceChanged.safeParse({ ...change, address: 'Damrak 1' }).success).toBe(false);
    expect(FindMyPlaceChanged.safeParse({ ...change, to: 'x'.repeat(201) }).success).toBe(false);
  });
});
