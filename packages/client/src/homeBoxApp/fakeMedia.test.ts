import { type HomeCallInput, type HomeCallName, type MediaActInput, StepsBody } from '@whombat/home-api/v2';
import {
  MEDIA_KEYS as keys,
  MEDIA_CALL_EXAMPLES,
  MEDIA_REFUSED,
  MEDIA_REFS as refs,
} from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

it('requires 2.35 and the current role on every direct demo call', async () => {
  const old = createFakeHomeApp({ minor: 34 }).session;
  const member = createFakeHomeApp({ as: 'member' }).session;
  const admin = createFakeHomeApp({ as: 'admin' }).session;
  const owner = createFakeHomeApp().session;
  for (const [name, example] of Object.entries(MEDIA_CALL_EXAMPLES)) {
    const call = name as keyof typeof MEDIA_CALL_EXAMPLES;
    const input = example.input as HomeCallInput<typeof call>;
    await expect(old.call(call, input)).rejects.toMatchObject({ code: 'unknown_call' });
    if (call !== 'media' && call !== 'media.act')
      await expect(member.call(call, input)).rejects.toMatchObject({ code: 'not_allowed' });
    if (call.startsWith('online') || call.endsWith('.confirm'))
      await expect(admin.call(call, input)).rejects.toMatchObject({ code: 'not_allowed' });
  }
  for (const { call, input } of MEDIA_REFUSED)
    await expect(owner.call(call, input as HomeCallInput<HomeCallName>)).rejects.toMatchObject({
      code: 'invalid_input',
    });
  const request = MEDIA_CALL_EXAMPLES['media.act'].input;
  expect(await member.call('media.act', request)).toMatchObject({ status: 'confirmed' });
  expect(await member.call('media.act', request)).toMatchObject({ again: true });
  expect(await createFakeHomeApp({ health: 'paused' }).session.call('media.act', request)).toMatchObject({
    why: 'paused',
  });
});

it('keeps outage evidence, never signs in, expires consent and lets the owner forget a revoked account', async () => {
  let time = Date.UTC(2031, 6, 9);
  const s = createFakeHomeApp({ now: () => new Date(time), migration: 'not_started' }).session;
  expect(await s.call('migration.maintenance', {})).toEqual({ status: 'none' });
  const page = await s.call('online', {});
  if (page.status !== 'accounts') throw Error(page.status);
  expect(page).toMatchObject({
    on: false,
    providers: [{ signIn: 'not_offered' }],
    accounts: [
      {
        signedIn: null,
        failure: { code: 'unreachable' },
        appliances: [{ connected: false, fresh: false, operation: null }],
      },
      { signedIn: null, failure: { code: 'rate_limited' } },
    ],
  });
  const create = {
    revision: page.revision,
    action: 'create',
    provider: 'home_connect',
    consentDays: 1,
    label: 'Houseboat',
  } as const;
  expect(await s.call('online.set', { ...create, scopes: ['monitor', 'settings'] })).toMatchObject({
    why: 'scope_not_offered',
  });
  const made = await s.call('online.set', { ...create, scopes: ['identify'] });
  if (made.status !== 'done' || !made.account) throw Error(made.status);
  expect(made.account).toMatchObject({ status: 'off', signedIn: null, granted: [] });
  const account = made.account.account;
  const enabled = await s.call('online.set', {
    revision: made.revision,
    action: 'enable',
    account,
    on: true,
  });
  if (enabled.status !== 'done') throw Error(enabled.why);
  expect(enabled.account).toMatchObject({ status: 'needs_sign_in' });
  time += 86400000;
  const later = await s.call('online', {});
  if (later.status !== 'accounts') throw Error(later.status);
  expect(later.accounts.find((a) => a.account === account)).toMatchObject({ status: 'expired' });
  const revoked = await s.call('online.set', { revision: later.revision, action: 'revoke', account });
  if (revoked.status !== 'done') throw Error(revoked.why);
  expect(
    await s.call('online.set', { revision: revoked.revision, action: 'renew', account, days: 2 }),
  ).toMatchObject({ why: 'revoked' });
  expect(await s.call('online.set', { revision: revoked.revision, action: 'forget', account })).toMatchObject(
    { status: 'done', account: null },
  );
});

it('reviews the local rule without a migration, checks room pins and expires the grant without replay', async () => {
  let time = Date.UTC(2031, 6, 9);
  const s = createFakeHomeApp({
    now: () => new Date(time),
    as: 'admin',
    route: 'home_network',
    migration: 'not_started',
  }).session;
  const step = {
    do: 'media',
    player: keys.denSpeaker,
    room: 'den',
    act: { kind: 'tune_radio', preset: 'news-dab' },
  };
  const save = async (room: string, rule?: string) => {
    const body = StepsBody.parse({
      kind: 'steps',
      when: [{ on: 'start' }],
      onlyIf: [],
      do: [{ ...step, room }],
      until: null,
    });
    const { draft } = await s.call('rules.draft', { name: 'Morning news', takesOver: [], body, rule });
    return s.call('rules.save', { draft });
  };
  const saved = await save('den');
  expect(saved).toMatchObject({ rooms: ['den'], on: false, body: { do: [step] } });
  const subject = { rule: saved.rule };
  const read = () => s.call('media.review', { subject });
  const first = await read();
  if (first.status !== 'review') throw Error(first.why);
  const grant = { subject, reviewed: first.review, days: 1 };
  expect(await s.call('media.grant', grant)).toMatchObject({ grant: { by: 'admin', covers: true } });
  time += 86400000;
  expect(await read()).toMatchObject({ grant: { state: 'expired', covers: false } });
  expect(await s.call('media.revoke', { subject })).toEqual({ status: 'revoked' });
  await save('shed', subject.rule);
  expect(await s.call('media.grant', grant)).toMatchObject({ why: 'stale' });
  const blocked = await read();
  if (blocked.status !== 'review') throw Error(blocked.why);
  expect(blocked).toMatchObject({ blocks: true, steps: [{ problem: 'wrong_room' }] });
  expect(await s.call('media.grant', { ...grant, reviewed: blocked.review })).toMatchObject({
    why: 'blocked',
  });
  const page = await s.call('media', {});
  expect(page.players.find((p) => p.player === keys.denSpeaker)?.radio).toBe('jazz-fm');
  const volume: MediaActInput = {
    player: keys.denSpeaker,
    act: { kind: 'group_volume', group: keys.denGroup, percent: 30 },
    request: 'raise-volume-01',
    confirmed: false,
  };
  expect(await s.call('media.act', volume)).toMatchObject({ why: 'offline' });
  expect(await s.call('media.act', volume)).toMatchObject({ again: true, why: 'offline' });
});

it('keeps old jobs in the direct demo after confirming and withdrawing', async () => {
  const s = createFakeHomeApp({ migration: 'ready' }).session;
  const page = await s.call('migration.maintenance', {});
  if (page.status !== 'review') throw Error(page.status);
  const confirm = { revision: page.revision, ref: refs.purge, confirm: true };
  const write = 'migration.maintenance.confirm';
  expect(await s.call(write, { ...confirm, ref: refs.shell })).toMatchObject({ why: 'stays' });
  const result = await s.call(write, confirm);
  if (result.status !== 'done') throw Error(result.why);
  expect(await s.call(write, confirm)).toMatchObject({ why: 'stale' });
  expect(await s.call(write, { ...confirm, revision: result.revision, confirm: false })).toMatchObject({
    row: { confirmed: null },
  });
  expect(await s.call('migration.maintenance', {})).toMatchObject({ rows: page.rows, totals: page.totals });
});
