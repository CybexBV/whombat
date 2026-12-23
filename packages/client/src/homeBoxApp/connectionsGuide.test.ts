import type { HomeCallInput } from '@whombat/home-api/v2';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { type ConnectionGuideStart, createConnectionGuide } from './connectionsGuide';
import { type ConnectionFamily, connectionLoginOf } from './connectionsSetup';
import { createFakeHomeApp, type FakeHomeAppOptions } from './fake';
import { FAKE_SOURCE_SECRETS as S } from './fakeConnections';

type Input = HomeCallInput<'connections.setup'>;
const settled = (guide: ReturnType<typeof createConnectionGuide>) =>
  vi.waitFor(() => {
    const { busy, change } = guide.state();
    if (busy || change.busy) throw new Error('busy');
  });

function open(
  family: ConnectionFamily,
  start: ConnectionGuideStart = { kind: 'add' },
  options: FakeHomeAppOptions = {},
  box = createFakeHomeApp(options),
) {
  const sent: Input[] = [];
  const answers: string[] = [];
  let fail: ((input: Input) => boolean) | null = null;
  const api: HomeAppApi = {
    async call(call, input) {
      sent.push(input as Input);
      const out = await box.session.call(call, input);
      // The box did it, and its answer got lost.
      if (fail?.(input as Input)) throw new Error(`lost ${JSON.stringify(input)}`);
      answers.push(JSON.stringify(out));
      return out;
    },
  };
  const states: string[] = [];
  const guide = createConnectionGuide(family, start, {
    api: () => api,
    familyName: 'Mine',
    onState: () => states.push(JSON.stringify(guide.state())),
  });
  return { guide, sent, answers, states, box, lose: (f: typeof fail) => (fail = f) };
}
const at = (g: ReturnType<typeof open>['guide'], address: string, more = {}) =>
  g.setWhere({ ...g.state().where, address, ...more });
const actions = (sent: Input[]) => sent.map((i) => i.action);
const rowOf = async (box: ReturnType<typeof createFakeHomeApp>, name: string) => {
  const out = await box.session.call('connections.setup', { action: 'summary' });
  const row = out.status === 'summary' && out.summary.connections.find((c) => c.name === name);
  if (!row) throw new Error(`no ${name}`);
  return row;
};

describe('connecting something', () => {
  it('shows who answers before a login goes anywhere, then saves once', async () => {
    const { guide, sent } = open('unifi_protect');
    at(guide, '192.168.4.2');
    await guide.begin();
    expect(guide.state()).toMatchObject({
      step: 'identity',
      draft: { identity: { name: 'Camera console' } },
    });
    await guide.accept();
    expect(actions(sent)).toEqual(['begin']);
    expect(guide.state().step).toBe('signIn');
    await guide.signIn({ kind: 'api_key', key: S.apiKey });
    const { found, settings, step } = guide.state();
    expect(step).toBe('choose');
    // Every camera is there, and none is chosen for the owner.
    expect(found).toHaveLength(3);
    expect(settings).toMatchObject({ name: 'Porch cameras', items: [] });
    const [door] = found;
    if (door?.kind !== 'camera') throw new Error('no camera');
    guide.tick(door.item, true);
    expect(guide.state().settings?.items).toMatchObject([
      { name: 'Front door', snapshot: false, liveView: [] },
    ]);
    guide.check();
    await settled(guide);
    expect(guide.state().change.preview).toMatchObject({
      kind: 'add',
      network: { port: 443, effect: 'open' },
    });
    await guide.confirm();
    expect(guide.state()).toMatchObject({ step: 'done', change: { saved: { again: false } } });
    await guide.undo();
    expect(guide.state().change.undone).toBe(true);
    expect(actions(sent).filter((a) => a === 'confirm')).toHaveLength(1);
  });

  it('counts the tries, and starts over when Home waits', async () => {
    const { guide } = open('unifi_protect');
    at(guide, '192.168.4.2');
    await guide.begin();
    await guide.accept();
    await guide.signIn({ kind: 'api_key', key: 'not it' });
    expect(guide.state()).toMatchObject({
      step: 'signIn',
      problem: { is: 'problem', problem: 'login_refused', triesLeft: 4 },
    });
    for (let i = 0; i < 4; i++) await guide.signIn({ kind: 'api_key', key: 'not it' });
    expect(guide.state()).toMatchObject({ step: 'where', draft: null, where: { address: '192.168.4.2' } });
  });

  it('sends no login by itself where there is none, and picks the only player', async () => {
    const many = open('heos');
    at(many.guide, '192.168.4.30');
    await many.guide.begin();
    expect(many.sent[1]).toMatchObject({ action: 'signIn', login: { kind: 'none' } });
    expect(many.guide.state()).toMatchObject({ step: 'choose', settings: { items: [] } });
    const one = open('pjlink');
    at(one.guide, '192.168.4.32');
    await one.guide.begin();
    expect(one.guide.state().step).toBe('signIn');
    await one.guide.signIn({ kind: 'password', password: S.password });
    expect(one.guide.state().settings?.items).toMatchObject([{ name: 'Attic projector', permission: 'ask' }]);
  });

  it('connects a screen by the device that moves it, without an address', async () => {
    const { guide, sent } = open('home_screen');
    await guide.begin();
    expect(guide.state().problem).toEqual({ is: 'where', why: 'whichHint' });
    guide.setWhere({
      ...guide.state().where,
      screen: { value: 'cinema-screen.position', media: 'projection_screen' },
    });
    await guide.begin();
    expect(sent[0]).toMatchObject({ target: { screen: { media: 'projection_screen' } } });
    expect(guide.state().step).toBe('choose');
  });

  it.each([
    ['open', '192.168.4.3', { kind: 'none' }],
    ['plain', '192.168.4.5', { kind: 'account', username: S.username, password: S.password }],
  ] as const)(
    'asks “I understand” for a broker that is %s, before it asks the box',
    async (protection, address, login) => {
      const { guide, sent } = open('mqtt');
      at(guide, address, { tls: false, port: '1883' });
      await guide.begin();
      await guide.signIn(login);
      expect(guide.state()).toMatchObject({ step: 'choose', draft: { protection } });
      guide.check();
      await settled(guide);
      expect(actions(sent)).not.toContain('preview');
      await guide.confirm();
      expect(actions(sent)).not.toContain('confirm');
      guide.understand(true);
      await settled(guide);
      expect(guide.state().change.preview).not.toBeNull();
      guide.understand(false);
      expect(guide.state().change.preview).toBeNull();
      guide.understand(true);
      await settled(guide);
      await guide.confirm();
      expect(guide.state().change.saved?.connection?.via).toMatchObject({ push: 'mqtt' });
    },
  );

  it('asks again with the same request after an answer that got lost', async () => {
    const { guide, sent, lose } = open('mqtt');
    at(guide, '192.168.4.3');
    await guide.begin();
    await guide.accept();
    await guide.signIn({ kind: 'account', username: S.username, password: S.password });
    guide.check();
    await settled(guide);
    lose((i) => i.action === 'confirm');
    await guide.confirm();
    expect(guide.state().change.problem).toEqual({ is: 'lost' });
    // The session may have ended with it: the question stays.
    guide.sessionEnded();
    lose(null);
    await guide.confirm();
    const [first, second] = sent.filter((i) => i.action === 'confirm');
    expect(second).toEqual(first);
    expect(guide.state()).toMatchObject({ step: 'done', change: { saved: { again: true } } });
  });

  it('keeps the choices, not the login, when the session ends', async () => {
    const { guide } = open('frigate');
    at(guide, '192.168.4.20');
    await guide.begin();
    await guide.accept();
    const login = { kind: 'account', username: S.username, password: S.password } as const;
    await guide.signIn(login);
    const item = guide.state().found[0];
    if (item?.kind !== 'camera') throw new Error('no camera');
    guide.tick(item.item, true);
    const { settings } = guide.state();
    if (!settings) throw new Error('no settings');
    guide.edit({ ...settings, items: settings.items.map((i) => ({ ...i, name: 'Terrace camera' })) });
    guide.sessionEnded();
    expect(guide.state()).toMatchObject({ step: 'where', draft: null, problem: { is: 'expired' } });
    await guide.begin();
    await guide.accept();
    expect(guide.state().step).toBe('signIn');
    await guide.signIn(login);
    expect(guide.state().settings?.items).toMatchObject([{ name: 'Terrace camera' }]);
  });

  it('leaves alone what the owner unticked, however often they sign in', async () => {
    const { guide } = open('unifi_protect');
    at(guide, '192.168.4.2');
    const login = { kind: 'api_key', key: S.apiKey } as const;
    const signIn = async () => {
      if (guide.state().step === 'where') {
        await guide.begin();
        await guide.accept();
      }
      await guide.signIn(login);
    };
    const refOf = (name: string) => {
      const row = guide.state().found.find((f) => f.kind !== 'devices' && f.name === name);
      if (row?.kind !== 'camera') throw new Error(`no ${name}`);
      return row.item;
    };
    const ticked = () => {
      const { found, settings } = guide.state();
      return found.flatMap((f) =>
        f.kind !== 'devices' && settings?.items.some((i) => i.item === f.item) ? [f.name] : [],
      );
    };
    await signIn();
    const all = guide.state().found.flatMap((f) => (f.kind === 'camera' ? [f.name] : []));
    const [gone = '', ...rest] = all;
    expect(rest.length).toBeGreaterThan(1);
    for (const name of all) guide.tick(refOf(name), true);
    const { settings } = guide.state();
    if (!settings) throw new Error('no settings');
    guide.edit({
      ...settings,
      items: settings.items.map((i) => (i.item === refOf(gone) ? { ...i, name: 'The gate' } : i)),
    });
    guide.tick(refOf(gone), false);
    // On the same draft, then on a new one.
    await signIn();
    expect(ticked()).toEqual(rest);
    guide.back();
    expect(guide.state().step).toBe('where');
    await signIn();
    expect(ticked()).toEqual(rest);
    // “None” clears the list without unticking one by one.
    const before = guide.state().settings;
    if (!before) throw new Error('no settings');
    guide.edit({ ...before, items: [] });
    await signIn();
    expect(ticked()).toEqual([]);
    expect(guide.keepsake().choices.size).toBe(0);
    // Ticked again, it is as they had set it.
    guide.tick(refOf(gone), true);
    expect(guide.state().settings?.items).toMatchObject([{ name: 'The gate' }]);
  });

  it('forgets its draft when the owner leaves', async () => {
    const { guide, sent } = open('unifi_protect');
    at(guide, '192.168.4.2');
    await guide.begin();
    guide.close();
    expect(actions(sent)).toEqual(['begin', 'cancel']);
  });
});

describe('changing a saved one', () => {
  const sources = { sources: { connections: 'seeded' } } as const;

  it('opens on the choices without reaching the device, and looks again when asked', async () => {
    const box = createFakeHomeApp(sources);
    const connection = await rowOf(box, 'Porch cameras');
    const { guide, sent } = open('unifi_protect', { kind: 'change', connection }, {}, box);
    await guide.open();
    expect(actions(sent)).toEqual(['connection']);
    expect(guide.state()).toMatchObject({ step: 'choose', settings: { items: [{}, {}] } });
    await guide.lookAgain();
    expect(sent.at(-1)).toMatchObject({ action: 'signIn', login: { kind: 'keep' } });
    expect(guide.state().found).toHaveLength(3);
    expect(guide.state().settings?.items).toHaveLength(2);
    guide.check();
    await settled(guide);
    expect(guide.state().change.preview?.kind).toBe('change');
  });

  it('shows old and new side by side when something else answers, and sends it nothing', async () => {
    const box = createFakeHomeApp(sources);
    const connection = await rowOf(box, 'Holiday cameras');
    const { guide, sent } = open('unifi_protect', { kind: 'identity', connection }, {}, box);
    await guide.open();
    expect(guide.state()).toMatchObject({ step: 'identity', draft: { identityChanged: true } });
    expect(guide.state().saved?.identity).not.toEqual(guide.state().draft?.identity);
    guide.reject();
    expect(actions(sent)).toEqual(['connection', 'begin', 'cancel']);
  });

  it('asks only for the new login when the same one answers', async () => {
    const box = createFakeHomeApp(sources);
    const connection = await rowOf(box, 'Porch cameras');
    const { guide } = open('unifi_protect', { kind: 'login', connection }, {}, box);
    await guide.open();
    expect(guide.state().step).toBe('signIn');
    await guide.signIn({ kind: 'api_key', key: S.apiKey });
    expect(guide.state().settings?.items).toHaveLength(2);
  });
});

describe('a login', () => {
  it('is in one call, and in nothing the guide keeps, says or was answered', async () => {
    const { guide, sent, answers, states, lose } = open('mqtt');
    at(guide, '192.168.4.3');
    await guide.begin();
    await guide.accept();
    const login = { kind: 'account', username: 'home', password: S.password } as const;
    // An error can repeat its input. It is dropped, so it can't reach a report.
    lose((i) => i.action === 'signIn');
    await expect(guide.signIn(login)).resolves.toBeUndefined();
    expect(guide.state().problem).toEqual({ is: 'failed' });
    lose(null);
    await guide.signIn(login);
    guide.check();
    await settled(guide);
    await guide.confirm();
    expect(sent.filter((i) => JSON.stringify(i).includes(S.password)).map((i) => i.action)).toEqual([
      'signIn',
      'signIn',
    ]);
    expect([...answers, ...states].join()).not.toContain(S.password);
  });

  it('may be left empty only where the device may have none', () => {
    const none = { username: '', secret: '' };
    expect(connectionLoginOf('mqtt', none)).toEqual({ login: { kind: 'none' } });
    expect(connectionLoginOf('pjlink', none)).toEqual({ login: { kind: 'none' } });
    // Each says what is missing there: a page with one field for a key has no username.
    expect(connectionLoginOf('unifi_protect', none)).toEqual({ problem: 'noKey' });
    expect(connectionLoginOf('frigate', none)).toEqual({ problem: 'both' });
    expect(connectionLoginOf('mqtt', { username: 'home', secret: '' })).toEqual({ problem: 'both' });
    expect(connectionLoginOf('esphome', { username: '', secret: 'short' })).toEqual({ problem: 'badKey' });
    expect(connectionLoginOf('esphome', { username: '', secret: ` ${S.noiseKey}\n` })).toEqual({
      login: { kind: 'noise_key', key: S.noiseKey },
    });
  });
});
