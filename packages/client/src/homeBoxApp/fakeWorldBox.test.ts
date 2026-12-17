import { deriveSeedKeypair, sha256Hex } from '@whombat/core/audit';
import {
  AlarmSetup,
  AppSensorsInput,
  CLAIM_JOBS,
  HOME_LINK_CHUNK_BYTES,
  MigrationLedgerInput,
  type OperationReviewOf,
  type PeerIdString,
  PushSetupInput,
  RulesLightingInput,
  readHomeInviteLink,
  StepsBody,
} from '@whombat/home-api/v2';
import {
  APP_SENSOR_EXAMPLES,
  GROUP_ACTION_EXAMPLES as actions,
  CHANNEL_EXAMPLES,
  GROUP_EXAMPLES,
  HERON_SETUP,
  RULES_HELPERS_EXAMPLES as helpers,
  INES_QUIET,
  LEDGER_EXAMPLES,
  LIGHTING_EXAMPLES,
  LIGHTING_REFS,
  MOTION_TEMPLATE,
  NIGHT_LANDING_BODY,
  NIGHT_LANDING_BODY_BEFORE_2_32,
  NIGHT_LANDING_REPAIRED_BODY,
  OCCUPANCY_TEMPLATE_HOLD,
  PUSH_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import {
  fingerprint,
  generateIdentity,
  memoryByteStreamPair,
  peerIdFromEd25519PublicKey,
} from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { FAKE_HOME_ASSISTANT, type FakeMigrationScenario } from '../homeBox/fakeMigration';
import { openHomeAppSessionOverPipe } from '../homeBox/v2/app-session';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeLiveEvent } from '../homeBox/v2/session';
import { WINDOW_ALERT } from './fakeIncidents';
import {
  FAKE_WORLD_HOME_LETTERS,
  type FakeWorldHome,
  fakeWorldHomeScenario,
  fakeWorldJoinCode,
} from './fakeWorld';
import { createFakeWorldHomeBox, type FakeWorldHomeBox, fakeWorldStreamPipe } from './fakeWorldBox';
import { createFakeWorldWhombats } from './fakeWorldWhombat';

const pair = deriveSeedKeypair('linden-lane', 'fake-world-box-test');
const KEY = {
  seed: pair.secretKey,
  key: peerIdFromEd25519PublicKey(
    Uint8Array.from(pair.publicKey.match(/../g) ?? [], (h) => Number.parseInt(h, 16)),
  ),
};
const DEVICE = 'dev_7KQ2M4XD';

async function start(scenario: 'fresh' | 'shared', migration?: FakeMigrationScenario) {
  const home = fakeWorldHomeScenario(scenario, {
    now: new Date(),
    key: { ...KEY, fingerprint: fingerprint(KEY.key) },
    networks: [DEVICE],
    ...(migration && { migration }),
  }) as FakeWorldHome;
  const saved: FakeWorldHome[] = [];
  const linked: string[] = [];
  const box = createFakeWorldHomeBox({
    home,
    publicKey: pair.publicKey,
    save: (h) => saved.push(h),
    deviceOf: () => DEVICE,
    onLinks: (keys) => linked.push(...keys),
  });
  return { box, saved, linked };
}

function letters(box: FakeWorldHomeBox, from: 'app' | 'other' = 'app') {
  const [mine, theirs] = memoryByteStreamPair();
  box.accept('letters', theirs, from);
  return fakeWorldStreamPipe(mine);
}

async function session(
  box: FakeWorldHomeBox,
  identity: Awaited<ReturnType<typeof generateIdentity>>,
  route: 'whombat' | 'own_link' | 'home_network' = 'whombat',
  appKind: 'browser' | 'phone' = 'browser',
  minor?: number,
  lang?: 'en' | 'nl',
) {
  const [mine, theirs] = memoryByteStreamPair();
  box.accept('app', theirs, 'app', route);
  return openHomeAppSessionOverPipe({
    box: box.key as PeerIdString,
    pipe: fakeWorldStreamPipe(mine),
    identity,
    appKind,
    appVersion: '1.0.0',
    lang,
    ...(minor !== undefined && { api: { major: 2, minor } }),
  });
}

const whombatKey = async () => (await generateIdentity()).peerId as PeerIdString;

describe('the fake world’s Home box', () => {
  it('makes the first to prove the letters its owner, with every job for the Whombat they name', async () => {
    const { box, linked } = await start('fresh');
    const app = await generateIdentity();
    const link = await whombatKey();
    const outcome = await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
      link: { key: link, device: 'Burrow HQ' },
    });
    expect(outcome.ok === true && outcome.done.role).toBe('owner');
    const owner = box.home().people[0];
    expect(owner?.ways.find((w) => w.kind === 'whombat')).toMatchObject({
      key: link,
      device: DEVICE,
      jobs: CLAIM_JOBS,
    });
    expect(linked).toContain(link);

    const s = await session(box, app);
    expect(s.state()).toMatchObject({ state: 'open', you: { name: 'Mara Okafor', role: 'owner' } });
    expect((await s.call('me', {})).ways).toHaveLength(2);
    // The owner chooses the update channel (2.2), and the Home box keeps it.
    expect((await s.call('settings', {})).updates.channel).toBe('stable');
    expect((await s.call('updates.channel.set', { channel: 'beta' })).channel).toBe('beta');
    expect((await s.call('settings', {})).updates.channel).toBe('beta');
    await s.close();
  });

  it('shows new letters after a wrong try', async () => {
    const { box } = await start('fresh');
    const outcome = await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: await generateIdentity(),
      letters: 'AAAAAA',
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    expect(outcome.ok === false && outcome.refused.reason).toBe('wrong_letters');
    expect(box.home().letters).not.toBe(FAKE_WORLD_HOME_LETTERS);
    expect(box.home().tries).toBe(1);
  });

  it('keeps a later join waiting for the owner’s yes, and the owner sees others’ ways by kind only', async () => {
    const { box } = await start('fresh');
    const owner = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: owner,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    const s = await session(box, owner);
    const heard: HomeLiveEvent[] = [];
    s.onLive((e) => heard.push(e));

    const code = await box.otherJoins({ name: 'Sanne Visser', kind: 'phone' });
    const joins = await s.call('joins', {});
    expect(joins.joins).toMatchObject([{ name: 'Sanne Visser', kind: 'phone', fingerprint: code }]);
    await expect
      .poll(() => heard.some((e) => e.type === 'message' && e.message.kind === 'join_waiting'))
      .toBe(true);

    const row = await s.call('joins.approve', { join: joins.joins[0]?.join as string, role: 'member' });
    expect(row).toMatchObject({ name: 'Sanne Visser', role: 'member', ways: [{ kind: 'phone' }] });
    expect(row.ways?.[0]).not.toHaveProperty('name');
    expect(box.home().joins).toHaveLength(0);
    await s.close();
  });

  it('answers its owner’s remote help over its own Link, and tells them when it changes', async () => {
    const { box } = await start('fresh');
    const owner = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: owner,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    const s = await session(box, owner);
    const heard: HomeLiveEvent[] = [];
    s.onLive((e) => heard.push(e));
    const day = { level: 'fix', duration: 'day' } as const;
    expect(await s.call('remoteHelp', {})).toMatchObject({ grant: null, link: false });
    // Without a passkey under that RP ID the app confirms in a dialog.
    expect(await s.call('remoteHelp.confirmBegin', { ...day, rpId: 'whombat.app' })).toEqual({
      nonce: null,
      options: null,
    });
    await expect(s.call('remoteHelp.start', day)).rejects.toMatchObject({
      error: { code: 'remote_help', problem: 'link_off' },
    });
    await s.call('ownLink.set', { on: true });
    const on = await s.call('remoteHelp.start', day);
    expect(on.grant).toMatchObject({ level: 'fix', grantedBy: { name: 'Mara Okafor' } });
    const changed = (e: HomeLiveEvent) =>
      e.type === 'message' && e.message.kind === 'changed' && e.message.what.includes('remote_help');
    await expect.poll(() => heard.some(changed)).toBe(true);
    const visit = box.remoteHelp.visit({ transcript: 'root@home:~# exit\n' });
    expect((await s.call('remoteHelp.visits', {})).visits.map((v) => v.id)).toEqual([visit]);
    expect(await s.call('remoteHelp.transcript', { visitId: visit as string })).toMatchObject({
      text: 'root@home:~# exit\n',
      next: null,
    });
    expect((await s.call('remoteHelp.stop', {})).grant).toBeNull();
    await s.close();
  });

  it('answers the join of the app under test when the owner says yes from their phone', async () => {
    const { box } = await start('shared');
    const mara = await generateIdentity();
    const link = await whombatKey();
    const waiting = joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: mara,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
      link: { key: link, device: 'Burrow HQ' },
    });
    await expect.poll(() => box.home().joins.length).toBe(1);
    expect(fakeWorldJoinCode(mara.peerId)).toBe(fakeWorldJoinCode(box.home().joins[0]?.key as string));
    box.ownerAnswers('member');
    const outcome = await waiting;
    expect(outcome.ok === true && outcome.done.role).toBe('member');

    // A member sees names and roles, never anyone's ways in.
    const s = await session(box, mara);
    const people = await s.call('people', {});
    expect(people.people.map((p) => p.ways)).toEqual([null, null, null]);
    await expect(s.call('rules.operations', { view: 'gaps' })).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'admin' },
    });
    await expect(s.call('rules.lighting', { action: 'options' })).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'admin' },
    });
    await expect(s.call('joins', {})).rejects.toMatchObject({ error: { code: 'not_allowed' } });
    expect(await s.call('me.leave', {})).toEqual({ left: true });
    expect(box.home().people.some((p) => p.name === 'Mara Okafor')).toBe(false);
  });

  it('adds a Whombat to its owner through an invite, which works once', async () => {
    const { box } = await start('fresh');
    const mara = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: mara,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    const s = await session(box, mara);
    const you = (await s.call('me', {})).person;
    const made = await s.call('invites.make', { person: you, kind: 'whombat' });
    expect(made.link.box).toBe(box.key);
    expect(box.home().invites[0]?.codeHash).not.toContain(made.link.code);

    const office = await whombatKey();
    const use = () =>
      joinHomeBoxByInviteOverPipe({
        pipe: letters(box),
        appIdentity: mara,
        expectedHomeBoxPeerId: box.key as PeerIdString,
        code: made.link.code,
        joiner: { kind: 'browser', device: 'Firefox' },
        link: { key: office, device: 'Spare room' },
      });
    expect((await use()).ok).toBe(true);
    expect(box.home().people[0]?.ways.map((w) => w.kind)).toEqual(['browser', 'whombat']);
    const again = await use();
    expect(again.ok === false && again.refused.reason).toBe('invite');
    await s.close();
  });
});

describe('the fake world’s Whombats', () => {
  it('list only their own link and carry a tunnel’s pieces in order', async () => {
    const { box } = await start('shared');
    const events: { topic: string; message: { kind: string; seq?: number } }[] = [];
    const whombats = createFakeWorldWhombats({
      box: () => box,
      publish: (_device, topic, event) => events.push({ topic, message: event.message as never }),
    });
    const asker = { device: DEVICE, key: await whombatKey(), endpoint: 'endpoint', owner: true };
    const call = (call: string, input: unknown = {}) =>
      whombats.call(asker, { api: { major: 2, minor: 0 }, lang: 'en', call, input });

    // Teo's Whombats are on it; this one isn't.
    expect(call('boxes')).toMatchObject({ ok: true, output: { boxes: [] } });
    expect(call('join.find')).toMatchObject({ ok: true, output: { waiting: [{ claimed: true }] } });
    expect(call('tunnel.open', { to: 'home_box', box: box.key })).toMatchObject({
      ok: false,
      error: { code: 'not_linked' },
    });

    const handle = box.home().handle;
    const opened = call('tunnel.open', { to: 'letters', box: handle });
    if (!opened.ok) throw new Error('no tunnel');
    const tunnel = (opened.output as { tunnel: string }).tunnel;
    // A piece ahead of its turn waits; a repeat closes the tunnel.
    expect(call('tunnel.send', { tunnel, seq: 1, data: 'AAAA' }).ok).toBe(true);
    expect(call('tunnel.send', { tunnel, seq: 1, data: 'AAAA' })).toMatchObject({
      ok: false,
      error: { code: 'tunnel' },
    });
    await expect.poll(() => events.at(-1)?.message.kind).toBe('sealed_closed');
    expect(events.every((e) => e.topic === `homebox:${tunnel}`)).toBe(true);
    expect(whombats.open()).toBe(0);
  });
});

describe('the fake world’s move from Home Assistant', () => {
  it('takes Bring in’s zip as chunks after its call, and refuses one whose bytes don’t add up', async () => {
    const { box } = await start('fresh');
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
      link: { key: await whombatKey(), device: 'Burrow HQ' },
    });
    const s = await session(box, app);
    if (!s.callWithBytes) throw new Error('no callWithBytes');
    // Three chunks: two of 32 KiB and the rest.
    const zip = new Uint8Array(HOME_LINK_CHUNK_BYTES * 2 + 1000).map((_, i) => (i * 31) & 0xff);
    const sent: number[] = [];
    const preview = await s.callWithBytes(
      'import.preview',
      { from: { kind: 'zip', bytes: zip.byteLength, sha256: sha256Hex(zip) } },
      zip,
      (n, total) => {
        expect(total).toBe(zip.byteLength);
        sent.push(n);
      },
    );
    expect(preview.preview).toMatch(/^bring-in-/);
    expect(sent).toEqual([HOME_LINK_CHUNK_BYTES, HOME_LINK_CHUNK_BYTES * 2, zip.byteLength]);
    // The session goes on: an ordinary call after it is answered as ever.
    expect((await s.call('me', {})).ways).toHaveLength(2);
    await expect(
      s.callWithBytes(
        'import.preview',
        { from: { kind: 'zip', bytes: zip.byteLength, sha256: 'a'.repeat(64) } },
        zip,
      ),
    ).rejects.toMatchObject({ error: { code: 'import_source', source: 'zip', problem: 'unreadable' } });
    // Stopped by the app: answered unreachable at once, and the session goes on.
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      s.callWithBytes(
        'import.preview',
        { from: { kind: 'zip', bytes: zip.byteLength, sha256: sha256Hex(zip) } },
        zip,
        undefined,
        stopped.signal,
      ),
    ).rejects.toMatchObject({ error: { code: 'unreachable' } });
    expect((await s.call('me', {})).ways).toHaveLength(2);
    // Stopped halfway: the rest isn't sent, an empty last chunk ends the upload, and the session goes on.
    const halfway = new AbortController();
    await expect(
      s.callWithBytes(
        'import.preview',
        { from: { kind: 'zip', bytes: zip.byteLength, sha256: sha256Hex(zip) } },
        zip,
        (n) => {
          if (n === HOME_LINK_CHUNK_BYTES) halfway.abort();
        },
        halfway.signal,
      ),
    ).rejects.toMatchObject({ error: { code: 'unreachable' } });
    expect((await s.call('me', {})).ways).toHaveLength(2);
    await s.close();
  });

  it('keeps setup in direct owner sessions across reconnects and refuses even retries through a relay', async () => {
    const { box } = await start('fresh');
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'New owner',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    box.linkOn();
    const direct = await session(box, app, 'home_network');
    const channels = 'devices.channels';
    const setup = 'push.setup';
    const choice = await direct.call(channels, CHANNEL_EXAMPLES.writerPreview.input);
    if (choice.status !== 'preview') throw new Error(choice.status);
    const writer = { ...CHANNEL_EXAMPLES.writerConfirm.input, confirm: choice.confirm };
    expect(await direct.call(channels, writer)).toMatchObject({
      status: 'saved',
      again: false,
      tie: { chosen: { by: 'New owner' } },
    });
    const add = await direct.call(setup, PushSetupInput.parse(PUSH_EXAMPLES.addPreview.input));
    if (add.status !== 'preview' || !add.confirm) throw new Error(add.status);
    const save = { action: 'confirm', confirm: add.confirm, request: 'request_add_1' } as const;
    await direct.close();

    const relay = await session(box, app);
    const denied = { error: { code: 'not_allowed', need: 'owner' } };
    await expect(relay.call(channels, { action: 'summary' })).rejects.toMatchObject(denied);
    await expect(relay.call(setup, { action: 'summary' })).rejects.toMatchObject(denied);
    await expect(relay.call(channels, writer)).rejects.toMatchObject(denied);
    await expect(relay.call(setup, save)).rejects.toMatchObject(denied);
    await relay.close();

    const link = await session(box, app, 'own_link');
    expect(await link.call(channels, writer)).toMatchObject({ status: 'saved', again: true });
    expect(await link.call(setup, save)).toMatchObject({ status: 'saved', again: false });
    await link.close();
    const back = await session(box, app);
    await expect(back.call(setup, save)).rejects.toMatchObject(denied);
    await back.close();
  });

  it('keeps 2.29 commands and helper changes across sealed owner sessions, excluding the relay', async () => {
    const { box } = await start('fresh');
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'New owner',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    box.linkOn();
    const direct = await session(box, app, 'home_network');
    const p = await direct.call('groups.actions', actions.preview.input);
    if (p.status !== 'preview') throw new Error(p.status);
    expect(p.writes.map((w) => w.member)).toEqual(actions.preview.output.writes.map((w) => w.member));
    const run = { ...actions.run.input, confirm: p.confirm };
    expect(await direct.call('rules.helpers', helpers.set.input)).toEqual(helpers.set.output);
    await direct.close();
    const relay = await session(box, app);
    await expect(relay.call('groups.actions', run)).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'owner' },
    });
    await expect(relay.call('rules.helpers', helpers.imported.input)).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'admin' },
    });
    const link = await session(box, app, 'own_link');
    const result = await link.call('groups.actions', run);
    expect(result).toMatchObject({
      status: 'ran',
      again: false,
      outcomes: [{ result: 'confirmed' }, { result: 'confirmed' }, { result: 'confirmed' }],
    });
    expect(await link.call('groups.actions', run)).toEqual({ ...result, again: true });
    await expect(relay.call('groups.actions', run)).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'owner' },
    });
    await link.call('control', {
      device: 'living-reading-lamp',
      control: 'on',
      value: false,
      request: 'rq_manual_change',
    });
    expect(await link.call('groups.actions', actions.result.input)).toMatchObject({
      again: true,
      outcomes: [
        { result: 'confirmed' },
        { result: 'confirmed' },
        { result: 'overridden', reading: { on: false } },
      ],
    });
    expect(await link.call('rules.helpers', helpers.set.input)).toMatchObject({
      again: true,
      helper: { reading: { value: 4 } },
    });
    const created = await link.call('rules.helpers', { ...helpers.save.input, helper: 'visits' });
    if (created.status !== 'saved') throw new Error(created.status);
    const undo = { action: 'undo', undo: created.undo } as const;
    await expect(relay.call('rules.workshop', undo)).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
    expect(await link.call('rules.workshop', undo)).toMatchObject({ status: 'undone' });
    await link.close();
    await relay.close();
  });

  it('keeps a group preview on this box across direct sessions and blocks relay reads, saves and replays', async () => {
    const { box } = await start('fresh');
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'New owner',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    box.linkOn();
    const direct = await session(box, app, 'home_network');
    const preview = await direct.call('groups', GROUP_EXAMPLES.approvePreview.input);
    if (preview.status !== 'preview') throw new Error(preview.status);
    const save = { ...GROUP_EXAMPLES.confirm.input, confirm: preview.confirm };
    await direct.close();
    const relay = await session(box, app);
    const denied = { error: { code: 'not_allowed', need: 'owner' } };
    await expect(relay.call('groups', GROUP_EXAMPLES.group.input)).rejects.toMatchObject(denied);
    await expect(relay.call('groups', save)).rejects.toMatchObject(denied);
    const link = await session(box, app, 'own_link');
    expect(await link.call('groups', save)).toMatchObject({
      again: false,
      group: { held: 1, reviewed: { by: 'New owner' } },
    });
    await expect(relay.call('groups', save)).rejects.toMatchObject(denied);
    await relay.close();
    await link.close();
    const back = await session(box, app, 'home_network');
    expect(await back.call('groups', save)).toMatchObject({ again: true });
    expect(await back.call('groups', GROUP_EXAMPLES.group.input)).toMatchObject({
      rules: [{ state: 'held' }],
    });
    await back.close();
  });

  it('scopes inventory access to the route and reports to the phone in the sealed session', async () => {
    const { box } = await start('fresh', 'ready');
    const browser = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: browser,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Rowan',
      joiner: { kind: 'browser', device: 'Studio browser' },
    });
    const relay = await session(box, browser);
    const call = 'migration.entities';
    expect(await relay.call(call, { action: 'entries' })).toMatchObject({ why: 'route' });
    const summary = await relay.call(call, { action: 'summary' });
    if (summary.status !== 'summary') throw new Error(summary.status);
    await relay.close();
    box.linkOn();
    const direct = await session(box, browser, 'own_link');
    const preview = await direct.call(call, {
      action: 'baseline.preview',
      revision: summary.summary.revision,
      accept: { kind: 'freeze' },
    });
    if (preview.status !== 'preview') throw new Error(preview.status);
    const confirm = {
      action: 'baseline.confirm' as const,
      confirm: preview.confirm,
      request: 'rq_accept_list',
    };
    expect(await direct.call(call, confirm)).toMatchObject({ status: 'saved' });
    const person = (await direct.call('me', {})).person;
    const invite = await direct.call('invites.make', { person, kind: 'app' });
    const phone = await generateIdentity();
    const joined = await joinHomeBoxByInviteOverPipe({
      pipe: letters(box),
      appIdentity: phone,
      expectedHomeBoxPeerId: box.key as PeerIdString,
      code: invite.link.code,
      joiner: { kind: 'phone', device: 'Studio phone' },
    });
    if (!joined.ok) throw new Error('Phone not joined');
    const mobile = await session(box, phone, 'home_network', 'phone');
    const grant = await mobile.call('app.sensors', AppSensorsInput.parse(APP_SENSOR_EXAMPLES.bind.input));
    if (grant.status !== 'bound') throw new Error(grant.status);
    const send = {
      action: 'report' as const,
      binding: grant.binding.binding,
      readings: [{ sensor: 'battery_level' as const, percent: 39, at: grant.binding.since }],
    };
    expect(await direct.call('app.sensors', send)).toMatchObject({ why: 'unknown_ref' });
    expect(await mobile.call('app.sensors', send)).toMatchObject({ kept: ['battery_level'] });
    expect(await direct.call('app.sensors', { action: 'mine' })).toMatchObject({
      bindings: [{ thisOne: false, readings: [{ percent: 39 }] }],
    });
    await mobile.close();
    await direct.call('me.ways.remove', { way: joined.done.way });
    expect(await direct.call('app.sensors', { action: 'household' })).toMatchObject({ phones: [] });
    await direct.close();
    const back = await session(box, browser);
    expect(await back.call(call, confirm)).toMatchObject({ why: 'route' });
    await back.close();
  });

  it('checks the route of each sealed session before a ledger change or retry', async () => {
    const { box } = await start('fresh', 'ready');
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
    });
    const call = 'migration.ledger';
    const add = MigrationLedgerInput.parse(LEDGER_EXAMPLES.taskAdd.input);
    const relay = await session(box, app);
    expect(await relay.call(call, { action: 'summary' })).toMatchObject({ summary: { revision: 7 } });
    expect(await relay.call(call, add)).toMatchObject({ status: 'refused', why: 'route' });
    await relay.close();
    box.linkOn();
    const direct = await session(box, app, 'own_link');
    expect(await direct.call(call, add)).toMatchObject({ status: 'saved', again: false });
    await direct.close();
    const back = await session(box, app);
    expect(await back.call(call, add)).toMatchObject({ status: 'refused', why: 'route', revision: 8 });
    await back.close();
  });

  it('answers the move over the session and the Whombats, and keeps it in its record', async () => {
    const { box, saved } = await start('fresh', 'ready');
    const app = await generateIdentity();
    const link = await whombatKey();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Mara Okafor',
      joiner: { kind: 'browser', device: 'Firefox' },
      link: { key: link, device: 'Burrow HQ' },
    });
    const whombats = createFakeWorldWhombats({ box: () => box, publish: () => {} });
    const ask = (key: string, call: string, input: unknown = {}) =>
      whombats.call(
        { device: DEVICE, key, endpoint: 'endpoint', owner: true },
        { api: { major: 2, minor: 4 }, lang: 'en', call, input },
      );
    expect(ask(link, 'ha.candidates')).toMatchObject({
      ok: true,
      output: { candidates: [{ ha: FAKE_HOME_ASSISTANT.ha, test: { state: 'works' } }] },
    });
    // A Whombat the Home box never met answers its owner all the same: the app carries the token across.
    const other = await whombatKey();
    expect(ask(other, 'ha.candidates')).toMatchObject({
      ok: true,
      output: { candidates: [{ ha: FAKE_HOME_ASSISTANT.ha }] },
    });
    expect(
      ask(other, 'ha.handOver', {
        connection: FAKE_HOME_ASSISTANT.connection,
        box: box.key,
        home: 'Linden Lane',
      }),
    ).toMatchObject({ ok: true, output: { tokenName: 'Whombat Home · Linden Lane' } });
    expect(
      ask(link, 'ha.handOver', { connection: FAKE_HOME_ASSISTANT.connection, box: box.key }),
    ).toMatchObject({
      ok: true,
      output: { tokenName: 'Whombat Home · Linden Lane' },
    });

    const s = await session(box, app);
    expect((await s.call('migration', {})).shadow?.ready).not.toBeNull();
    expect((await s.call('pause', {})).reason).toBe('shadow');
    expect((await s.call('migration.set', { do: 'take_over', what: { stage: 'control' } })).state).toBe(
      'taking_over',
    );
    await s.call('migration.set', { do: 'take_over', what: { stage: 'room', group: 'whole-home' } });
    expect((await s.call('overview', {})).migration?.takeOver).not.toBeNull();
    await s.close();

    const record = saved.at(-1) as FakeWorldHome;
    expect(record.migration).toMatchObject({ phase: 'control' });
    const again = createFakeWorldHomeBox({ home: record, publicKey: pair.publicKey, save: () => {} });
    expect(again.migration.migration()).toEqual(box.migration.migration());
  });
});

describe('operation reviews over a sealed Home session', () => {
  async function connected(migration?: FakeMigrationScenario) {
    const { box } = await start('fresh', migration);
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Robin',
      joiner: { kind: 'browser', device: 'Studio browser' },
    });
    const s = await session(box, app, 'home_network');
    async function review(of: OperationReviewOf, limit?: number) {
      const out = await s.call('rules.operations', { view: 'review', of, limit });
      if (out.status !== 'review') throw new Error(JSON.stringify(out));
      return out.review;
    }
    return { box, app, s, review };
  }
  it('keeps repair drafts private across sealed sessions, rechecks the digest and protects older apps', async () => {
    const { box, app, s, review } = await connected();
    const other = await generateIdentity();
    const waiting = joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: other,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Robin',
      joiner: { kind: 'phone', device: 'Workshop phone' },
    });
    await expect.poll(() => box.home().joins.length).toBe(1);
    box.ownerAnswers('admin');
    expect((await waiting).ok).toBe(true);
    const admin = await session(box, other, 'whombat', 'phone');
    const old = await session(box, app, 'home_network', 'browser', 31);
    try {
      const rule = LIGHTING_REFS.landing;
      const routine = { action: 'routine', rule } as const;
      const current = await admin.call('rules.lighting', routine);
      if (current.status !== 'routine') throw Error(current.status);
      expect(current.routine.problems).toMatchObject([{ why: 'stale' }]);
      const input = RulesLightingInput.parse({
        ...LIGHTING_EXAMPLES.repair.input,
        seen: current.routine.digest,
      });
      const result = await admin.call('rules.lighting', input);
      if (result.status !== 'repair') throw Error(result.status);
      const { draft } = result.draft;
      expect((await s.call('rule', { rule })).body).toEqual(NIGHT_LANDING_BODY);
      const of = { of: 'draft', draft } as const;
      expect(await s.call('rules.operations', { view: 'review', of })).toMatchObject({
        status: 'refused',
        why: 'not_found',
      });
      const checked = await admin.call('rules.operations', { view: 'review', of });
      if (checked.status !== 'review') throw Error(checked.status);
      const save = { draft, reviewed: checked.review.digest };
      await expect(s.call('rules.save', save)).rejects.toMatchObject({ error: { code: 'not_found' } });
      await expect(admin.call('rules.save', { draft })).rejects.toMatchObject({
        error: { code: 'invalid_input' },
      });
      await expect(old.call('rules.lighting', routine)).rejects.toMatchObject({
        error: { code: 'unknown_call' },
      });
      const legacy = await old.call('rule', { rule });
      expect(legacy.body).toEqual(NIGHT_LANDING_BODY_BEFORE_2_32);
      expect(legacy.editable).toBe(false);
      await expect(
        old.call('rules.draft', { rule, name: 'Landing', body: legacy.body, takesOver: [] }),
      ).rejects.toMatchObject({ error: { code: 'unsupported_version' } });
      const saved = await admin.call('rules.save', save);
      expect(saved).toMatchObject({ on: true, rule, accepted: { named: true } });
      expect(saved.body).toEqual(NIGHT_LANDING_REPAIRED_BODY);
      expect(await s.call('rules.lighting', routine)).toMatchObject({
        routine: { problems: [], hold: { seconds: 600 } },
      });
      expect(await admin.call('rules.lighting', input)).toMatchObject({ why: 'changed' });
      expect((await review({ of: 'rule', rule })).held?.state).toBe('reviewed');
    } finally {
      await Promise.all([old.close(), admin.close(), s.close()]);
    }
  });

  it('protects a household template and its reviewed hold when an older app reconnects', async () => {
    const { box, app, s } = await connected();
    const old = await session(box, app, 'home_network', 'phone', 31);
    try {
      const plain = {
        action: 'template.save' as const,
        name: 'Evening',
        about: 'Evening',
        body: StepsBody.parse(NIGHT_LANDING_BODY_BEFORE_2_32),
        params: [],
      };
      const saved = await s.call('rules.workshop', { ...plain, hold: { ...OCCUPANCY_TEMPLATE_HOLD } });
      if (saved.status !== 'saved' || saved.saved.what !== 'template') throw Error('save');
      const { template } = saved.saved;
      const read = await old.call('rules.workshop', { action: 'template', template });
      expect(read.status === 'template' && read.template.hold).toBeUndefined();
      await expect(old.call('rules.workshop', { ...plain, template, revision: 1 })).rejects.toMatchObject({
        error: { code: 'unsupported_version' },
      });
      const input = { action: 'instantiate' as const, name: 'Landing', template, revision: 1, args: [] };
      await expect(old.call('rules.workshop', { ...input, hold: 0 })).rejects.toMatchObject({
        error: { code: 'invalid_input', paths: ['hold'] },
      });
      for (const client of [old, s]) {
        const preview = await client.call('rules.workshop', client === s ? { ...input, hold: 0 } : input);
        if (preview.status !== 'instance' || !preview.review) throw Error('instance');
        expect(preview.hold).toBe(client === s ? null : undefined);
        const done = await client.call('rules.workshop', { action: 'instance.save', review: preview.review });
        if (done.status !== 'saved' || done.saved.what !== 'rule') throw Error('save');
        expect(await s.call('rules.lighting', { action: 'routine', rule: done.saved.rule })).toMatchObject({
          routine: { on: false, hold: client === s ? null : { seconds: 900, scope: 'device' } },
        });
      }
    } finally {
      await Promise.all([s.close(), old.close()]);
    }
  });
  it('lets an admin review a move over the relay without exposing its direction', async () => {
    const { box } = await start('shared');
    const app = await generateIdentity();
    const waiting = joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Robin',
      joiner: { kind: 'phone', device: 'Studio phone' },
    });
    await expect.poll(() => box.home().joins.length).toBe(1);
    box.ownerAnswers('admin');
    expect((await waiting).ok).toBe(true);
    const s = await session(box, app, 'whombat', 'phone');
    try {
      const { draft } = await s.call('scenes.draft', {
        name: 'Blinds',
        room: null,
        sets: [{ device: 'living-blind', control: 'move', value: 'down' }],
      });
      const result = await s.call('rules.operations', { view: 'review', of: { of: 'draft', draft } });
      expect(result).toMatchObject({
        status: 'review',
        review: {
          effects: [
            { kind: 'scene' },
            { operation: 'move', terms: { retry: 'never', feedback: 'movement' } },
          ],
        },
      });
      expect(JSON.stringify(result)).not.toContain('"down"');
    } finally {
      await s.close();
    }
  });
  const stale = 'a'.repeat(32);
  const changed = { error: { code: 'expired', operation: { problem: 'review_changed', at: null } } };
  it('saves a scene, detects a changed level across pages, and accepts an edit while on', async () => {
    const { s, review } = await connected();
    try {
      const sceneDraft = async (value: number, scene?: string) => {
        const { draft } = await s.call('scenes.draft', {
          scene,
          name: 'Sunrise',
          room: 'kitchen',
          sets: [{ device: 'kitchen-ceiling', control: 'level', value }],
        });
        const r = await review({ of: 'draft', draft });
        await expect(s.call('scenes.save', { draft, reviewed: stale })).rejects.toMatchObject(changed);
        const saved = await s.call('scenes.save', { draft, reviewed: r.digest });
        expect(saved.accepted).toEqual({ review: r.digest, named: true, grant: r.grant });
        expect(await s.call('rules.operations', { view: 'review', of: { of: 'draft', draft } })).toEqual({
          status: 'refused',
          why: 'not_found',
          digest: null,
        });
        return saved.scene;
      };
      const scene = await sceneDraft(31);
      const make = async (rule?: string) =>
        s.call('rules.draft', {
          rule,
          name: 'Morning',
          body: {
            kind: 'steps',
            when: [{ on: 'start' }],
            onlyIf: [],
            do: [
              { do: 'scene', scene },
              { do: 'wait', seconds: 15 },
            ],
            until: null,
          },
          takesOver: [],
        });
      const { draft } = await make();
      const of = { of: 'draft', draft } as const;
      const a = await review(of, 1);
      expect(a.effects).toMatchObject([{ kind: 'scene', scene }]);
      if (!a.next) throw new Error('missing next page');
      const page = { view: 'review', of, page: a.next } as const;
      expect(await s.call('rules.operations', page)).toMatchObject({
        review: {
          from: 1,
          effects: [
            { operation: 'brightness', value: 'kitchen-ceiling.level', inScene: { scene, step: 0 } },
            { kind: 'wait', seconds: 15 },
          ],
        },
      });
      await sceneDraft(32, scene);
      const b = await review(of);
      expect(await s.call('rules.operations', page)).toEqual({
        status: 'refused',
        why: 'changed',
        digest: b.digest,
      });
      await expect(s.call('rules.save', { draft, reviewed: a.digest })).rejects.toMatchObject(changed);
      const saved = await s.call('rules.save', { draft, reviewed: b.digest });
      expect(saved.on).toBe(false);
      expect(saved.accepted).toBeUndefined();
      const rule = saved.rule;
      const current = await review({ of: 'rule', rule });
      expect(await s.call('rules.switch', { rule, on: true, reviewed: current.digest })).toMatchObject({
        on: true,
        accepted: { review: current.digest, named: true },
      });
      const edit = await make(rule);
      const next = await review({ of: 'draft', draft: edit.draft });
      expect(await s.call('rules.save', { draft: edit.draft, reviewed: next.digest })).toMatchObject({
        on: true,
        accepted: { review: next.digest },
      });
    } finally {
      await s.close();
    }
  });

  it('requires all current peer digests and keeps every rule off on a missed or stale peer', async () => {
    const { s, review } = await connected();
    try {
      const add = async (device: string) => {
        const { draft } = await s.call('rules.draft', {
          name: 'Lights',
          takesOver: ['automation.dawn'],
          body: {
            kind: 'steps',
            when: [{ on: 'start' }],
            onlyIf: [],
            do: [{ do: 'set', device, control: 'on', value: true }],
            until: null,
          },
        });
        return (await s.call('rules.save', { draft })).rule;
      };
      const rule = await add('kitchen-ceiling'),
        peer = await add('bedroom-lamp');
      const a = await review({ of: 'rule', rule }),
        b = await review({ of: 'rule', rule: peer });
      expect(a.together).toEqual([peer]);
      const input = { rule, on: true, reviewed: a.digest };
      await expect(s.call('rules.switch', input)).rejects.toMatchObject(changed);
      await expect(
        s.call('rules.switch', { ...input, together: [{ rule: peer, reviewed: stale }] }),
      ).rejects.toMatchObject(changed);
      for (const id of [rule, peer]) {
        expect((await s.call('rule', { rule: id })).on).toBe(false);
        expect((await review({ of: 'rule', rule: id })).held).toBeNull();
      }
      expect(
        await s.call('rules.switch', { ...input, together: [{ rule: peer, reviewed: b.digest }] }),
      ).toMatchObject({ accepted: { named: true, review: a.digest } });
      expect((await review({ of: 'rule', rule: peer })).held).toMatchObject({
        ...b.grant,
        state: 'reviewed',
      });
      expect((await s.call('rule', { rule: peer })).on).toBe(true);
    } finally {
      await s.close();
    }
  });

  it('saves a local workshop template off and reviews the second action before switching', async () => {
    const { s, review } = await connected();
    try {
      expect(await s.call('rules.operations', { view: 'gaps' })).toEqual({ status: 'gaps', gaps: null });
      const instance = await s.call('rules.workshop', {
        action: 'instantiate',
        template: MOTION_TEMPLATE.template,
        revision: 1,
        name: 'Keuken',
        args: [
          { param: 'movement', value: { kind: 'source', value: 'kitchen-presence.present' } },
          { param: 'light', value: { kind: 'target', device: 'kitchen-island', control: 'on' } },
          { param: 'quiet', value: { kind: 'duration', seconds: 180 } },
        ],
      });
      if (instance.status !== 'instance' || !instance.review) throw new Error(JSON.stringify(instance));
      const saved = await s.call('rules.workshop', { action: 'instance.save', review: instance.review });
      if (saved.status !== 'saved' || saved.saved.what !== 'rule') throw new Error(JSON.stringify(saved));
      const { rule } = saved.saved;
      expect(await s.call('rule', { rule })).toMatchObject({ on: false, body: instance.body });
      const r = await review({ of: 'rule', rule });
      expect(r.effects).toMatchObject([
        { value: 'kitchen-island.on', when: [] },
        { value: 'kitchen-island.on', when: [{ guard: 'until' }] },
      ]);
      expect(await s.call('rules.switch', { on: true, rule, reviewed: r.digest })).toMatchObject({
        on: true,
        accepted: { named: true },
      });
    } finally {
      await s.close();
    }
  });

  it('binds gaps to each import and refuses a partial scene across minor versions', async () => {
    const { box, app, s, review } = await connected('bring_in');
    const bringIn = async () => {
      const preview = await s.call('import.preview', {});
      expect(preview.operations).toEqual({ gaps: 3, skipped: 0, partialScenes: 1 });
      expect((await s.call('import.commit', { preview: preview.preview })).operations).toEqual(
        preview.operations,
      );
    };
    await bringIn();
    expect(await s.call('rules.lighting', { action: 'imports' })).toMatchObject({
      imports: {
        total: 3,
        items: [
          { outcome: 'joined', rule: LIGHTING_REFS.landingImported },
          { outcome: 'routed' },
          { outcome: 'stays' },
        ],
      },
    });
    expect(await s.call('rules.lighting', LIGHTING_EXAMPLES.compare.input)).toEqual(
      LIGHTING_EXAMPLES.compare.output,
    );
    const first = await s.call('rules.operations', { view: 'gaps', limit: 1 });
    if (first.status !== 'gaps' || !first.gaps?.next) throw new Error('missing gap page');
    const page = { view: 'gaps', page: first.gaps.next } as const;
    expect(await s.call('rules.operations', page)).toMatchObject({
      gaps: {
        from: 1,
        next: null,
        gaps: [{ code: 'templated_service' }, { domain: 'shell_command', service: null }],
      },
    });
    await bringIn();
    expect(await s.call('rules.operations', page)).toMatchObject({ status: 'refused', why: 'changed' });
    const scene = (await s.call('scenes', {})).scenes.find((x) => x.from === 'scene.homeaway')?.scene;
    if (!scene) throw new Error('missing imported scene');
    const { draft } = await s.call('rules.draft', {
      name: 'Departure',
      takesOver: [],
      body: { kind: 'steps', when: [{ on: 'start' }], onlyIf: [], do: [{ do: 'scene', scene }], until: null },
    });
    const { rule } = await s.call('rules.save', { draft });
    expect(await review({ of: 'rule', rule })).toMatchObject({
      accepts: false,
      partialScenes: [{ scene, why: 'bring_in', steps: 6, leftOut: 6 }],
    });
    await expect(s.call('rules.switch', { rule, on: true })).rejects.toMatchObject({
      error: { code: 'invalid_input', operation: { problem: 'partial_scene', scene } },
    });
    await s.close();
    const older = await session(box, app, 'home_network', 'browser', 27);
    try {
      await expect(older.call('rules.operations', { view: 'gaps' })).rejects.toMatchObject({
        error: { code: 'unknown_call' },
      });
      await expect(older.call('rules.switch', { rule, on: true, reviewed: stale })).rejects.toMatchObject({
        error: { code: 'invalid_input', paths: ['reviewed'] },
      });
      await expect(older.call('rules.switch', { rule, on: true })).rejects.toMatchObject({
        error: { code: 'invalid_input', paths: ['actions[0]'] },
      });
      expect(await older.call('import.preview', {})).not.toHaveProperty('operations');
    } finally {
      await older.close();
    }
  });
});

it('isolates a sealed alert by way, shares consent across the same person’s sessions and protects edits on downgrade', async () => {
  const { box } = await start('fresh');
  const first = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: first,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Eli Park',
    joiner: { kind: 'phone', device: 'Blue phone' },
  });
  const phone = await session(box, first, 'home_network', 'phone');
  const person = (await phone.call('me', {})).person;
  const invite = await phone.call('invites.make', { person, kind: 'app' });
  const second = await generateIdentity();
  await joinHomeBoxByInviteOverPipe({
    pipe: letters(box),
    appIdentity: second,
    expectedHomeBoxPeerId: box.key as PeerIdString,
    code: invite.link.code,
    joiner: { kind: 'phone', device: 'Other phone' },
  });
  const other = await session(box, second, 'home_network', 'phone');
  const legacy = await session(box, first, 'home_network', 'phone', 29);
  const guest = await generateIdentity();
  const waiting = joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: guest,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Niko Reed',
    joiner: { kind: 'browser', device: 'Tablet' },
  });
  await expect.poll(() => box.home().joins.length).toBe(1);
  box.ownerAnswers('member');
  expect((await waiting).ok).toBe(true);
  const member = await session(box, guest);
  try {
    const { ref, rule } = WINDOW_ALERT;
    const reply = { ref, action: 'checking' };
    expect(await phone.call('notify.alert.open', { ref })).toMatchObject({
      status: 'alert',
      alert: { late: false },
    });
    await other.call('notify.register', {
      token: { platform: 'apns', token: 'a'.repeat(64), appId: 'com.whombat.app' },
    });
    expect(await other.call('notify.alert.open', { ref })).toEqual({ status: 'unknown' });
    expect(await other.call('notify.alert.reply', reply)).toEqual({ status: 'refused', why: 'unknown' });
    await phone.call('notify.settings.set', { quiet: INES_QUIET });
    expect((await other.call('notify.settings', {})).quiet).toEqual(INES_QUIET);
    expect((await member.call('notify.settings', {})).quiet).toBeNull();
    expect(await member.call('notify.alert.open', { ref })).toEqual({ status: 'unknown' });
    expect(await member.call('notify.alert.reply', reply)).toEqual({ status: 'refused', why: 'unknown' });
    expect(await legacy.call('notify.settings', {})).not.toHaveProperty('quiet');
    await expect(legacy.call('notify.alert.open', { ref })).rejects.toMatchObject({ code: 'unknown_call' });
    await expect(legacy.call('presence.inputs', {})).rejects.toMatchObject({ code: 'unknown_call' });
    const old = await legacy.call('rule', { rule });
    expect(old).toMatchObject({ editable: false, body: { until: null } });
    await expect(
      legacy.call('rules.draft', { rule, name: old.name, body: old.body, takesOver: [] }),
    ).rejects.toMatchObject({ code: 'unsupported_version' });
    const current = await phone.call('rule', { rule });
    if (current.body.kind !== 'steps') throw Error('missing steps');
    const save = {
      action: 'template.save',
      name: 'Window check',
      about: 'An open window',
      body: { ...current.body, until: null },
      params: [],
    } as const;
    const saved = await phone.call('rules.workshop', { ...save, params: [] });
    if (saved.status !== 'saved' || saved.saved.what !== 'template') throw Error(saved.status);
    const template = saved.saved.template;
    const older = await legacy.call('rules.workshop', { action: 'template', template });
    if (older.status !== 'template') throw Error(older.status);
    expect(JSON.stringify(older.template.body)).not.toContain('incident');
    await expect(
      legacy.call('rules.workshop', {
        ...save,
        params: [],
        template,
        revision: older.template.revision,
        body: older.template.body,
      }),
    ).rejects.toMatchObject({ code: 'unsupported_version' });
    await phone.call('presence.share.set', { sharing: true });
    const state = await other.call('presence.inputs', {});
    const input = { revision: state.revision, ref: state.inputs[0]?.ref ?? '', consent: true };
    const privateInputs = await member.call('presence.inputs', {});
    expect(
      await member.call('presence.inputs.set', { ...input, revision: privateInputs.revision }),
    ).toMatchObject({ status: 'refused', why: 'unknown_ref' });
    expect(await phone.call('presence.inputs.set', input)).toMatchObject({ status: 'inputs' });
    expect(await other.call('presence.inputs.set', input)).toMatchObject({ why: 'stale' });
    expect((await other.call('presence.inputs', {})).inputs[0]?.counts).toBe(true);
    expect(await phone.call('notify.alert.reply', reply)).toMatchObject({ status: 'answered', again: false });
    expect(await other.call('notify.alert.reply', reply)).toEqual({ status: 'refused', why: 'unknown' });
    expect((await legacy.call('rules.runs', { rule })).runs[0]).toMatchObject({
      because: { by: 'program', reason: 'alert_answered' },
      notified: [{ why: 'link_off' }],
    });
  } finally {
    await Promise.all([phone.close(), other.close(), legacy.close(), member.close()]);
  }
});

it('isolates camera pieces across sealed connections with the very same identity and way', async () => {
  const { box, saved } = await start('fresh');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Kit Birch',
    joiner: { kind: 'phone', device: 'Green phone' },
  });
  const phone = await session(box, app, 'home_network', 'phone');
  const other = await session(box, app, 'home_network', 'phone');
  const link = await session(box, app, 'own_link', 'phone');
  const relay = await session(box, app);
  const old = await session(box, app, 'home_network', 'phone', 30);
  try {
    const door = { source: 'porch', camera: 'front-door' };
    const take = { ...door, action: 'take', quality: 'standard' } as const;
    const open = { ...door, quality: 'low', seconds: 60 } as const;
    const { person } = await phone.call('me', {});
    const grant = await link.call('cameras.access.set', {
      ...door,
      person,
      ops: ['stream', 'snapshot'],
      revision: 1,
      days: 2,
    });
    if (grant.status !== 'granted') throw Error(grant.why);
    const first = await phone.call('cameras.snapshot', take);
    if (first.status !== 'piece') throw Error(first.why);
    const next = { action: 'piece', snapshot: first.snapshot, index: 1 } as const;
    for (const peer of [link, other])
      expect(await peer.call('cameras.snapshot', next)).toEqual({
        status: 'refused',
        why: 'unknown_snapshot',
      });
    expect(await relay.call('cameras.snapshot', next)).toEqual({ status: 'refused', why: 'route' });
    expect(await relay.call('cameras.access', {})).toMatchObject({ why: 'route' });
    expect((await relay.call('cameras', {})).cameras[0]).toMatchObject({
      media: [],
      snapshot: [],
      stream: [],
    });
    expect((await link.call('cameras', {})).cameras[0]?.media).toEqual(['snapshot']);
    expect(await phone.call('cameras.snapshot', next)).toMatchObject({
      status: 'piece',
      index: 1,
      snapshot: first.snapshot,
    });
    expect(await link.call('cameras.stream.open', open)).toEqual({ status: 'refused', why: 'route' });
    const stream = await phone.call('cameras.stream.open', open);
    if (stream.status !== 'open') throw Error(stream.why);
    expect(await other.call('cameras.stream.open', open)).toMatchObject({ why: 'busy' });
    expect(await relay.call('cameras.stream.close', { session: stream.session })).toEqual({
      status: 'closed',
    });
    expect(await other.call('cameras.stream.open', open)).toMatchObject({ status: 'open' });
    const pending = await link.call('cameras.snapshot', take);
    if (pending.status !== 'piece') throw Error(pending.why);
    expect(
      await phone.call('cameras.access.revoke', { revision: grant.revision, grant: grant.grant.grant }),
    ).toMatchObject({ status: 'revoked' });
    expect(await link.call('cameras.snapshot', { ...next, snapshot: pending.snapshot })).toEqual({
      status: 'refused',
      why: 'no_grant',
    });
    expect(await other.call('cameras.stream.open', open)).toMatchObject({ why: 'no_grant' });
    expect(JSON.stringify(saved)).not.toMatch(/rtsps:|image\/jpeg|sn_|cg_/);
    await expect(old.call('cameras', {})).rejects.toMatchObject({ error: { code: 'unknown_call' } });
    const sources = await phone.call('rules.workshop', { action: 'sources' });
    const older = await old.call('rules.workshop', { action: 'sources' });
    if (sources.status !== 'sources' || older.status !== 'sources') throw Error('Workshop sources expected');
    expect(older.sources).toEqual(sources.sources.filter((s) => s.kind !== 'camera'));
    const ring = sources.sources.find((s) => s.kind === 'camera');
    if (!ring) throw Error('Missing camera');
    const edit = {
      action: 'source.permissions.set' as const,
      source: ring.source,
      revision: ring.revision,
      rules: [],
      fields: [],
    };
    expect(await old.call('rules.workshop', edit)).toMatchObject({ why: 'not_found' });
    const change = await phone.call('rules.workshop', edit);
    if (change.status !== 'saved') throw Error(change.status);
    expect(await old.call('rules.workshop', { action: 'undo', undo: change.undo })).toMatchObject({
      why: 'not_found',
    });
  } finally {
    await Promise.all([phone, other, link, relay, old].map((s) => s.close()));
    box.stop();
  }
});

it('keeps workflow drafts inside the box and checks grants and routes on every sealed call', async () => {
  const { box, saved } = await start('fresh', 'not_started');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'phone', device: 'Olive phone' },
  });
  const owner = await session(box, app, 'home_network', 'phone', 33, 'nl');
  const link = await session(box, app, 'own_link', 'phone');
  const relay = await session(box, app);
  const old = await session(box, app, 'home_network', 'phone', 32);
  const guest = await generateIdentity();
  const waiting = joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: guest,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Jo West',
    joiner: { kind: 'browser', device: 'Tablet' },
  });
  await expect.poll(() => box.home().joins.length).toBe(1);
  box.ownerAnswers('member');
  expect((await waiting).ok).toBe(true);
  const member = await session(box, guest, 'own_link');
  const remote = await session(box, guest);
  try {
    const kind = 'water';
    const open = { kind, action: 'open', from: 'saved' } as const;
    const draft = await owner.call('workflows.setup', open);
    if (draft.status !== 'draft') throw Error(draft.status);
    const read = { kind, action: 'read', section: 'zone' } as const;
    const rows = await link.call('workflows.setup', read);
    if (rows.status !== 'items') throw Error(rows.status);
    expect(rows.items[0]).toMatchObject({ item: { name: 'Bloembedden' } });
    expect(await relay.call('workflows.setup', read)).toMatchObject({ why: 'route' });
    await expect(member.call('workflows.setup', read)).rejects.toMatchObject({
      error: { code: 'not_allowed' },
    });
    await expect(old.call('workflows', { kind, part: 'summary' })).rejects.toMatchObject({
      error: { code: 'unknown_call' },
    });
    const preview = await link.call('workflows.setup', { kind, action: 'preview', draft: draft.draft });
    if (preview.status !== 'preview' || !preview.confirm) throw Error('preview');
    const save = { kind, action: 'save', confirm: preview.confirm, request: 'save-water' } as const;
    expect(await relay.call('workflows.setup', save)).toMatchObject({ why: 'route' });
    const grants = { action: 'list' } as const;
    expect(await relay.call('workflows.grants', grants)).toMatchObject({ why: 'route' });
    expect(await relay.call('workflows.payments', grants)).toMatchObject({ why: 'route' });
    expect(await link.call('workflows.payments', grants)).toMatchObject({
      status: 'requests',
      connection: 'none',
    });
    const person = (await member.call('me', {})).person;
    const run = {
      action: 'water.run',
      zone: 'beds',
      seconds: 120,
      revision: 1,
      request: 'run-garden',
    } as const;
    expect(await member.call('workflows.control', run)).toMatchObject({ why: 'no_grant' });
    const granted = await link.call('workflows.grants', {
      action: 'set',
      person,
      kind,
      item: 'beds',
      ops: ['run'],
      days: 2,
      revision: 1,
    });
    if (granted.status !== 'granted') throw Error(granted.status);
    expect(await remote.call('workflows.control', run)).toMatchObject({ why: 'route' });
    const queued = await member.call('workflows.control', run);
    expect(queued).toMatchObject({ status: 'done', revision: 2, again: false });
    expect(await member.call('workflows.control', run)).toEqual({ ...queued, again: true });
    expect(await member.call('workflows.control', { ...run, seconds: 90 })).toMatchObject({
      why: 'request_reused',
    });
    expect(await remote.call('workflows', { kind, part: 'queue' })).toMatchObject({
      queue: [{ zone: 'beds', by: person }],
    });
    expect(await owner.call('workflows.setup', save)).toMatchObject({ why: 'stale' });
    expect(
      await remote.call('workflows.control', { action: 'water.stop_all', request: 'stop-garden' }),
    ).toMatchObject({ status: 'done', revision: 3 });
    for (const role of ['admin', 'member'] as const) await owner.call('people.role', { person, role });
    expect(await link.call('workflows.grants', grants)).toMatchObject({ grants: [] });
    // A role change closes every session of that person. Their next one must not recover the grant.
    const rejoined = await session(box, guest, 'own_link');
    try {
      expect(
        await rejoined.call('workflows.control', { ...run, revision: 3, request: 'try-again' }),
      ).toMatchObject({ why: 'no_grant' });
    } finally {
      await rejoined.close();
    }
    expect(JSON.stringify(saved)).not.toContain(preview.confirm);
    expect(JSON.stringify(saved)).not.toContain('Bloembedden');
  } finally {
    await Promise.all([owner, link, relay, old, member, remote].map((s) => s.close()));
    box.stop();
  }
});

it('sets up a fresh disconnected alarm over sealed sessions and keeps each person’s requests separate', async () => {
  const { box } = await start('fresh');
  const app = await generateIdentity();
  const guest = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Kit Birch',
    joiner: { kind: 'phone', device: 'Green phone' },
  });
  const invite = readHomeInviteLink(await box.invite({ name: 'Sam Reed', role: 'member' }));
  if (!invite) throw Error('missing invite');
  const joined = await joinHomeBoxByInviteOverPipe({
    pipe: letters(box),
    appIdentity: guest,
    expectedHomeBoxPeerId: box.key as PeerIdString,
    code: invite.code,
    joiner: { kind: 'browser', device: 'Sam’s browser' },
  });
  if (!joined.ok) throw Error('missing guest');
  const phone = await session(box, app, 'home_network', 'phone');
  const link = await session(box, app, 'own_link', 'phone');
  const relay = await session(box, app, 'whombat', 'phone');
  const old = await session(box, app, 'home_network', 'phone', 33);
  const member = await session(box, guest, 'home_network');
  try {
    expect(await phone.call('alarm', {})).toEqual({ status: 'none' });
    await expect(old.call('alarm', {})).rejects.toMatchObject({ error: { code: 'unknown_call' } });
    await expect(member.call('alarm.setup', {})).rejects.toMatchObject({
      error: { code: 'not_allowed', need: 'owner' },
    });
    expect(await relay.call('alarm.setup', {})).toMatchObject({ status: 'refused', why: 'route' });
    const ownerId = (await phone.call('me', {})).person;
    const guestId = (await member.call('me', {})).person;
    const setup = AlarmSetup.parse({
      ...HERON_SETUP,
      grants: [
        { ...HERON_SETUP.grants[0], person: ownerId },
        { person: guestId, arm: ['house'], disarm: [], access: [] },
      ],
    });
    const p = await phone.call('alarm.setup.preview', { from: 'draft', revision: 0, setup });
    if (p.status !== 'preview' || !p.confirm) throw Error(JSON.stringify(p));
    const save = { revision: 0, confirm: p.confirm };
    expect(await relay.call('alarm.setup.save', save)).toMatchObject({ why: 'route' });
    const saved = await link.call('alarm.setup.save', save);
    if (saved.status !== 'saved' || !saved.digest) throw Error('setup not saved');
    expect(await phone.call('alarm.setup', {})).toMatchObject({
      setup,
      operation: 'off',
      undo: { to: 'none' },
    });
    expect(
      await phone.call('alarm.operation', {
        revision: saved.revision,
        digest: saved.digest,
        operation: 'shadow',
      }),
    ).toMatchObject({ status: 'set' });
    const view = await member.call('alarm', {});
    if (view.status !== 'alarm') throw Error(view.status);
    expect(view).toMatchObject({
      outputs: 'disconnected',
      gaps: null,
      you: { arm: ['house'], disarm: [], access: [] },
    });
    expect(JSON.stringify(view)).not.toContain(ownerId);
    const arm = {
      revision: view.revision,
      partition: 'house',
      mode: 'armed_night' as const,
      bypass: ['living_window'],
    };
    expect(await member.call('alarm.arm', arm)).toMatchObject({ why: 'not_granted' });
    const armed = await link.call('alarm.arm', arm);
    expect(armed.status).toBe('done');
    expect(await phone.call('alarm.arm', arm)).toMatchObject({ why: 'stale' });
    const disarm = { revision: armed.revision, partition: 'house' };
    const remote = await link.call('alarm.disarm', disarm);
    expect(remote).toMatchObject({ why: 'remote_not_allowed' });
    const denied = await member.call('alarm.disarm', { ...disarm, revision: remote.revision });
    expect(denied).toMatchObject({ why: 'not_granted' });
    const done = await phone.call('alarm.disarm', { ...disarm, revision: denied.revision });
    expect(done.status).toBe('done');
    const held = await member.call('alarm.access.secure', { access: 'drive_gate', revision: done.revision });
    expect(held.status).toBe('withheld');
    expect(
      await phone.call('alarm.access.release', { access: 'front_lock', revision: held.revision }),
    ).toMatchObject({ status: 'withheld' });
    expect(await member.call('alarm', {})).toMatchObject({
      access: [{ secured: 'secured' }, { secured: 'not_secured' }],
    });
    const undo = await link.call('alarm.setup.preview', { from: 'undo', revision: saved.revision });
    if (undo.status !== 'preview' || !undo.confirm) throw Error('missing undo');
    expect(
      await phone.call('alarm.setup.save', { confirm: undo.confirm, revision: saved.revision }),
    ).toMatchObject({ change: 'remove', revision: 0, operation: 'off' });
    expect(await member.call('alarm', {})).toEqual({ status: 'none' });
    expect(await phone.call('alarm.setup.preview', { from: 'undo', revision: 0 })).toMatchObject({
      why: 'nothing_to_undo',
    });
  } finally {
    await Promise.all([phone, link, relay, old, member].map((s) => s.close()));
    box.stop();
  }
});
