import { describe, expect, it, vi } from 'vitest';
import {
  createHomeAgentLinkStore,
  HOME_AGENT_FIRST_RIGHTS,
  HOME_AGENT_LINKS_MAX,
  HOME_AGENT_NO_RIGHTS,
  type HomeAgentLinkChoice,
  type HomeAgentPin,
  homeAgentAllows,
  homeAgentMayApply,
  homeAgentPermits,
  homeAgentRights,
  homeTopicRight,
  memoryHomeAgentLinkStore,
  withHomeAgentRight,
} from './agentLink';

const AT = '2026-12-19T10:00:00.000Z';
const pin: HomeAgentPin = {
  device: 'dev_office',
  appliance: 'peer_office',
  account: 'acc_mara',
  assistant: 'prn_dusty',
  name: 'Office',
  assistantName: 'Dusty',
};
const chosen = (rights = HOME_AGENT_FIRST_RIGHTS, p = pin): HomeAgentLinkChoice => ({
  kind: 'chosen',
  pin: p,
  rights,
  at: AT,
});
const mara = { home: 'home_linden', person: 'per_mara' };
const sam = { home: 'home_linden', person: 'per_sam' };

function storage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('what the assistant may do in a home', () => {
  it('each right needs the one before it', () => {
    expect(homeAgentRights({ control: true })).toEqual(HOME_AGENT_NO_RIGHTS);
    expect(homeAgentRights({ read: true, control: true })).toEqual({
      read: true,
      suggest: false,
      control: false,
    });
    expect(withHomeAgentRight(HOME_AGENT_NO_RIGHTS, 'control', true)).toEqual({
      read: true,
      suggest: true,
      control: true,
    });
    expect(withHomeAgentRight({ read: true, suggest: true, control: true }, 'read', false)).toEqual(
      HOME_AGENT_NO_RIGHTS,
    );
    expect(withHomeAgentRight(HOME_AGENT_FIRST_RIGHTS, 'suggest', false)).toEqual({
      read: true,
      suggest: false,
      control: false,
    });
  });

  it('a question needs the right its topic asks for, and an unknown topic needs the most', () => {
    expect(['device', 'energy', 'rule', 'control', 'routine', 'later'].map(homeTopicRight)).toEqual([
      'read',
      'read',
      'suggest',
      'control',
      'suggest',
      'control',
    ]);
    expect(homeAgentAllows(HOME_AGENT_FIRST_RIGHTS, 'rule')).toBe(true);
    expect(homeAgentAllows(HOME_AGENT_FIRST_RIGHTS, 'control')).toBe(false);
    expect(homeAgentMayApply(HOME_AGENT_FIRST_RIGHTS, 'routine')).toBe(true);
    expect(homeAgentMayApply(HOME_AGENT_FIRST_RIGHTS, 'control')).toBe(false);
    expect(homeAgentMayApply({ read: true, suggest: true, control: true }, 'unlock')).toBe(false);
  });
});

describe('the choice for each home and person', () => {
  it('starts unset and keeps each person’s choice apart', () => {
    const store = memoryHomeAgentLinkStore();
    expect(store.get(mara)).toEqual({ kind: 'unset' });
    store.put(mara, chosen());
    store.put(sam, { kind: 'off', at: AT });
    expect(store.get(mara)).toEqual(chosen());
    expect(store.get(sam)).toEqual({ kind: 'off', at: AT });
    expect(store.get({ home: 'home_orchard', person: 'per_mara' })).toEqual({ kind: 'unset' });
  });

  it('forgets one person or a whole home, and tells listeners', () => {
    const store = memoryHomeAgentLinkStore();
    const told = vi.fn();
    store.subscribe(told);
    store.put(mara, chosen());
    store.put(sam, { kind: 'skipped', at: AT });
    store.put({ home: 'home_orchard', person: 'per_mara' }, chosen());
    store.forget(mara);
    expect(store.get(mara)).toEqual({ kind: 'unset' });
    store.forgetHome('home_linden');
    expect(store.get(sam)).toEqual({ kind: 'unset' });
    expect(store.get({ home: 'home_orchard', person: 'per_mara' }).kind).toBe('chosen');
    expect(told).toHaveBeenCalledTimes(5);
  });

  it('keeps ids and names only, and refuses anything else', () => {
    const s = storage();
    const store = createHomeAgentLinkStore(s);
    store.put(mara, chosen());
    const saved = JSON.parse(s.map.get('whombat:home-agent-links') ?? '{}');
    expect(Object.keys(saved.rows[0].link.pin).sort()).toEqual(
      ['account', 'appliance', 'assistant', 'assistantName', 'device', 'name'].sort(),
    );
    expect(() =>
      store.put(
        mara,
        chosen(HOME_AGENT_FIRST_RIGHTS, { ...pin, token: 'secret' } as unknown as HomeAgentPin),
      ),
    ).toThrow();
    expect(store.get(mara)).toEqual(chosen());
  });

  it('reads a damaged record as switched off, and a new choice writes it anew', () => {
    const s = storage();
    const store = createHomeAgentLinkStore(s);
    store.put(mara, chosen());
    const saved = JSON.parse(s.map.get('whombat:home-agent-links') ?? '{}');
    saved.rows[0].link.rights = 'all';
    s.map.set('whombat:home-agent-links', JSON.stringify(saved));
    expect(store.get(mara)).toEqual({ kind: 'off', at: null });
    expect(store.get(sam)).toEqual({ kind: 'unset' });

    s.map.set('whombat:home-agent-links', '{not json');
    expect(store.get(sam)).toEqual({ kind: 'off', at: null });
    store.put(sam, { kind: 'skipped', at: AT });
    expect(store.get(sam)).toEqual({ kind: 'skipped', at: AT });
    expect(store.get(mara)).toEqual({ kind: 'unset' });
  });

  it('storage that can’t be reached keeps manual Ask as it always was', () => {
    const store = createHomeAgentLinkStore({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {},
    });
    store.put(mara, { kind: 'off', at: AT });
    expect(store.get(mara)).toEqual({ kind: 'unset' });
  });

  it('keeps the newest choices when it has too many', () => {
    const store = memoryHomeAgentLinkStore();
    for (let i = 0; i <= HOME_AGENT_LINKS_MAX; i++)
      store.put({ home: `home_${i}`, person: 'per_mara' }, { kind: 'skipped', at: AT });
    expect(store.get({ home: 'home_0', person: 'per_mara' })).toEqual({ kind: 'unset' });
    expect(store.get({ home: `home_${HOME_AGENT_LINKS_MAX}`, person: 'per_mara' }).kind).toBe('skipped');
  });

  it('reads the choice at the moment Home goes on', () => {
    const store = memoryHomeAgentLinkStore();
    expect(homeAgentPermits(store, mara, 'dev_any', { topic: 'control' })).toBe(true);
    store.put(mara, chosen());
    expect(homeAgentPermits(store, mara, 'dev_office', { topic: 'device' })).toBe(true);
    expect(homeAgentPermits(store, mara, 'dev_office', { topic: 'control' })).toBe(false);
    expect(homeAgentPermits(store, mara, 'dev_other', { topic: 'device' })).toBe(false);
    expect(homeAgentPermits(store, mara, 'dev_office', { apply: 'rule' })).toBe(true);
    expect(homeAgentPermits(store, mara, 'dev_office', { extra: true })).toBe(true);
    store.put(mara, chosen(withHomeAgentRight(HOME_AGENT_FIRST_RIGHTS, 'read', false)));
    expect(homeAgentPermits(store, mara, 'dev_office', { extra: true })).toBe(false);
    store.put(mara, { kind: 'off', at: AT });
    expect(homeAgentPermits(store, mara, 'dev_office', { topic: 'energy' })).toBe(false);
  });
});
