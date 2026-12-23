/**
 * Home's own login at Frigate, through the calls the app makes: one user for each Home box, that can only look, whose
 * login changes when it is made again, and nothing made while Frigate doesn't say what is there.
 */
import { BringBegun, BringHandedOver, type BringProblem, HOME_API } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  CERT_B,
  dummyTrust,
  fakeFrigate,
  fakePasskeys,
  fakeTouch,
  makeBoxIdentity,
  makeFakeServices,
  makeOwner,
  makeRow,
  makeScope,
  makeSignedLock,
} from '../test/home-bring';
import { openSealedLogin } from './crypto';
import { homeUserPrefix } from './frigate';
import { answerHomeBring, type HomeBringOptions } from './ops';

type Account = { kind: string; username: string; password: string };

function whombatAt(
  frigate: ReturnType<typeof fakeFrigate>,
  given: { pinned?: boolean; options?: HomeBringOptions } = {},
) {
  const pinned = given.pinned ?? true;
  const { services } = makeFakeServices([
    makeRow({
      id: 'con_frigate',
      catalogId: 'frigate',
      baseUrl: 'https://192.168.20.20:8971',
      fields: {
        url: 'https://192.168.20.20:8971',
        username: 'admin',
        ...(pinned ? { fingerprint: CERT_B } : {}),
      },
    }),
  ]);
  const options: HomeBringOptions = {
    passkeys: fakePasskeys('require').port,
    openSecret: () => 'admin-pw',
    recordAudit: async () => {},
    signedFetch: frigate.signedFetch,
    unsignedFetch: frigate.unsignedFetch,
    ...given.options,
  };
  /** One yes in a session of its own: the login Home gets, or why it got none. */
  return async (home = 'Linden Lane', box = makeBoxIdentity(1)): Promise<Account | BringProblem> => {
    const scope = makeScope();
    const call = (name: string, input: unknown) =>
      answerHomeBring(
        services,
        dummyTrust,
        makeOwner(),
        scope,
        { api: HOME_API, lang: 'en', call: name, input },
        options,
      );
    const begun = await call('bring.begin', { box: box.peerId, home, connections: ['con_frigate'] });
    if (!begun.ok) throw new Error(JSON.stringify(begun.error));
    const { ticket, passkey } = BringBegun.parse(begun.output);
    const lock = makeSignedLock(box, { family: 'frigate', address: '192.168.20.20', certificate: CERT_B });
    const handed = await call('bring.handOver', {
      ticket,
      touch: fakeTouch(passkey.challenge),
      items: [{ connection: 'con_frigate', lock: lock.lock }],
    });
    if (!handed.ok) throw new Error(JSON.stringify(handed.error));
    const [item] = BringHandedOver.parse(handed.output).items;
    if (item?.status !== 'sealed') return item?.problem as BringProblem;
    return (await openSealedLogin(lock.lock, item.login, lock.lockPrivateKey)) as Account;
  };
}
const nameOf = (got: Account | BringProblem) => (typeof got === 'string' ? got : got.username);
const homesOf = (frigate: ReturnType<typeof fakeFrigate>) =>
  [...frigate.users.keys()].filter((name) => name !== 'admin');

describe('Home’s own login at Frigate', () => {
  it('names the user after the home, in what Frigate has room for', () => {
    expect(homeUserPrefix('Linden Lane')).toBe('whombat_linden_lane');
    expect(homeUserPrefix('Café Huis #1!')).toBe('whombat_cafe_huis_1');
    expect(homeUserPrefix('The old mill by the river')).toBe('whombat_the_old_mil');
    for (const empty of ['   ', '我的家', '!!']) expect(homeUserPrefix(empty)).toBe('whombat_home');
  });

  it('makes one user that can only look, and finds it again whatever the home is called by then', async () => {
    const frigate = fakeFrigate();
    // Somebody else's, however much they look like Home's.
    for (const name of ['whombat_linden_lane', 'whombat_home_2', 'whombat_linden_lane_aaaaabbbbb', 'zoe'])
      frigate.users.set(name, { password: 'not ours', role: 'viewer' });
    const others = homesOf(frigate).length;
    const bring = whombatAt(frigate);
    const first = await bring();
    if (typeof first === 'string') throw new Error(first);
    expect(first).toMatchObject({ kind: 'account' });
    expect(first.username).toMatch(/^whombat_linden_lane_[a-z2-7]{10}$/);
    expect(first.username.length).toBeLessThanOrEqual(30);
    expect(first.password.length).toBeGreaterThanOrEqual(32);
    expect(frigate.users.get(first.username)).toEqual({ password: first.password, role: 'viewer' });
    for (const home of ['Linden Lane', 'The old mill', '我的家', 'Home'])
      expect(await bring(home)).toEqual(first);
    expect(homesOf(frigate)).toHaveLength(others + 1);
    // Nobody else's password was tried, and every session it opened is closed.
    expect(frigate.requests.filter((r) => r === 'POST /api/login')).toHaveLength(5);
    expect(frigate.sessions.size).toBe(0);
  });

  it('gives each Home box a user of its own', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate);
    const one = await bring('Linden Lane', makeBoxIdentity(1));
    const two = await bring('Linden Lane', makeBoxIdentity(2));
    if (typeof one === 'string' || typeof two === 'string') throw new Error('expected two logins');
    expect(two.username).not.toBe(one.username);
    expect(two.password).not.toBe(one.password);
    expect(await bring('Linden Lane', makeBoxIdentity(1))).toEqual(one);
    expect(homesOf(frigate)).toHaveLength(2);
  });

  it('never brings back the login of a user the owner removed', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate);
    const leaked = await bring();
    if (typeof leaked === 'string') throw new Error(leaked);
    frigate.users.delete(leaked.username);
    const next = await bring();
    if (typeof next === 'string') throw new Error(next);
    expect(next.username).not.toBe(leaked.username);
    expect(next.password).not.toBe(leaked.password);
    expect(homesOf(frigate)).toEqual([next.username]);
  });

  it.each([429, 500, 503, 'nothing'] as const)('makes nothing while signing in answers %s', async (says) => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate);
    const mine = await bring();
    frigate.now.login = says;
    for (let i = 0; i < 4; i++) expect(await bring()).toBe('unreachable');
    expect(homesOf(frigate)).toHaveLength(1);
    frigate.now.login = null;
    expect(await bring()).toEqual(mine);
    expect(homesOf(frigate)).toHaveLength(1);
  });

  it('finds the user it made when Frigate stopped answering right after', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate);
    frigate.now.login = 503;
    expect(await bring()).toBe('unreachable');
    const [made] = homesOf(frigate);
    frigate.now.login = null;
    expect(nameOf(await bring())).toBe(made);
    expect(homesOf(frigate)).toEqual([made]);
  });

  it('makes one for yeses from several sessions at once', async () => {
    const frigate = fakeFrigate({ delayMs: 5 });
    const bring = whombatAt(frigate);
    const all = await Promise.all([bring(), bring('Another name'), bring()]);
    expect(new Set(all.map(nameOf)).size).toBe(1);
    expect(homesOf(frigate)).toEqual([nameOf(all[0] as Account)]);
  });

  it('keeps a login that can do more than look to itself, and takes the user away again', async () => {
    const frigate = fakeFrigate({ makes: 'admin' });
    expect(await whombatAt(frigate)()).toBe('no_login');
    expect(homesOf(frigate)).toEqual([]);
    // Also when the answer to making it was lost.
    frigate.now.loseMade = true;
    expect(await whombatAt(frigate)()).toBe('no_login');
    expect(homesOf(frigate)).toEqual([]);
  });

  it('makes another one when the owner gave the first more rights, and only once', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate);
    const first = await bring();
    if (typeof first === 'string') throw new Error(first);
    frigate.users.set(first.username, { password: first.password, role: 'admin' });
    const second = await bring();
    expect(nameOf(second)).not.toBe(first.username);
    expect(await bring()).toEqual(second);
    expect(homesOf(frigate)).toHaveLength(2);
    expect(frigate.users.get(nameOf(second))?.role).toBe('viewer');
  });

  it('stops adding users when the owner changed the password of each', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate);
    for (let i = 0; i < 3; i++) {
      const got = await bring();
      if (typeof got === 'string') throw new Error(got);
      frigate.users.set(got.username, { password: `changed ${i}`, role: 'viewer' });
    }
    for (let i = 0; i < 3; i++) expect(await bring()).toBe('refused');
    expect(homesOf(frigate)).toHaveLength(3);
  });

  it('knows its user when the answer to making it was lost, and picks another name when one is taken', async () => {
    const lost = fakeFrigate();
    lost.now.loseMade = true;
    expect(nameOf(await whombatAt(lost)())).toBe(homesOf(lost)[0]);

    const crowded = fakeFrigate();
    crowded.now.taken = 2;
    expect(nameOf(await whombatAt(crowded)())).toBe(homesOf(crowded)[0]);
    crowded.users.clear();
    crowded.users.set('admin', { password: 'admin-pw', role: 'admin' });
    crowded.now.taken = 3;
    expect(await whombatAt(crowded)()).toBe('refused');
    expect(homesOf(crowded)).toEqual([]);
  });

  it('makes nothing when it can’t read who is there', async () => {
    for (const usersBody of [{ detail: 'changed shape' }, [{ name: 'admin' }], [null], ['admin', 7]]) {
      const frigate = fakeFrigate({ usersBody });
      expect(await whombatAt(frigate)()).toBe('refused');
      expect(homesOf(frigate)).toEqual([]);
    }
  });

  it('asks the bare address too where the name decided who answers, before anything is made', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate, { pinned: false });
    frigate.now.bare = 'another site';
    expect(await bring()).toBe('moved');
    expect(homesOf(frigate)).toEqual([]);
    frigate.now.bare = 'frigate';
    expect(nameOf(await bring())).toBe(homesOf(frigate)[0]);
  });

  it('ends in time when signing in as the Whombat hangs', async () => {
    const frigate = fakeFrigate();
    const bring = whombatAt(frigate, {
      options: { handOverDeadlineMs: 80, signedFetch: () => new Promise(() => {}) },
    });
    const from = Date.now();
    expect(await bring()).toBe('unreachable');
    expect(Date.now() - from).toBeLessThan(1_500);
  });
});
