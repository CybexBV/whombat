import { describe, expect, it } from 'vitest';
import { BOX_ASK_EXAMPLES, LINK_EXAMPLES, PAIR_EXAMPLES, SCREEN_ASKER } from '../src/examples.js';
import {
  Asker,
  BOX_ASKS,
  type BoxAskName,
  HOME_LINK_CHUNK_BYTES,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_LINK_PROLOGUE,
  HOME_PAIR_PROLOGUE,
  homeJsonBytes,
  LinkFrame,
  PairFrame,
  PairRefused,
} from '../src/index.js';

describe('the link between the boxes', () => {
  it.each(LINK_EXAMPLES)('$t fits', (frame) => {
    expect(LinkFrame.safeParse(frame).success).toBe(true);
  });

  it('has an example of every frame', () => {
    const kinds = LinkFrame.options.map((o) => o.shape.t.value).sort();
    expect([...new Set(LINK_EXAMPLES.map((f) => f.t))].sort()).toEqual(kinds);
  });

  it('never asks without saying who asks', () => {
    const ask = LINK_EXAMPLES.find((f) => f.t === 'ask');
    const { asker: _, ...anonymous } = ask ?? {};
    expect(LinkFrame.safeParse(anonymous).success).toBe(false);
  });

  it('keeps a whole chunk frame inside one secure-channel message', () => {
    const chunk = (bytes: number) => ({
      t: 'chunk',
      id: 'x'.repeat(64),
      seq: 0xffff_ffff,
      last: false,
      // Base64: four characters for every three bytes, padded.
      data: Buffer.alloc(bytes).toString('base64'),
    });
    expect(LinkFrame.safeParse(chunk(HOME_LINK_CHUNK_BYTES)).success).toBe(true);
    expect(LinkFrame.safeParse(chunk(HOME_LINK_CHUNK_BYTES + 3)).success).toBe(false);
    expect(homeJsonBytes(chunk(HOME_LINK_CHUNK_BYTES))).toBeLessThan(HOME_LINK_FRAME_MAX_BYTES);
  });

  it('lets the Home box ask only for its backups, its updates, the time and Home Assistant states', () => {
    expect(Object.keys(BOX_ASKS).sort()).toEqual([
      'backup.get',
      'backup.list',
      'backup.put',
      'ha.states',
      'time',
      'update.check',
      'update.get',
      'update.signed',
    ]);
    expect(LinkFrame.safeParse({ t: 'box_ask', id: 'box-00000002', ask: 'fetch', input: {} }).success).toBe(
      false,
    );
  });

  it('names its backups by the moment they were made', () => {
    const put = BOX_ASKS['backup.put'].input;
    const sha256 = 'f'.repeat(64);
    expect(put.safeParse({ name: 'home-20261212T021000Z.backup', bytes: 1, sha256 }).success).toBe(true);
    expect(put.safeParse({ name: '../whombat.backup', bytes: 1, sha256 }).success).toBe(false);
  });

  it('says, when it refuses Whombat, which version the Home box speaks and who must update', () => {
    const refused = LINK_EXAMPLES.find((f) => f.t === 'refused');
    expect(refused).toMatchObject({ api: { major: 2, minor: 0 }, whoMustUpdate: 'whombat' });
    const { api: _, ...withoutVersion } = refused ?? {};
    expect(LinkFrame.safeParse(withoutVersion).success).toBe(false);
  });

  it.each(Object.keys(BOX_ASK_EXAMPLES) as BoxAskName[])('box ask %s: its input and answer fit', (name) => {
    const example = BOX_ASK_EXAMPLES[name];
    expect(BOX_ASKS[name].input.safeParse(example.input).success).toBe(true);
    expect(BOX_ASKS[name].output.safeParse(example.output).success).toBe(true);
    expect(
      LinkFrame.safeParse({ t: 'box_ask', id: 'box-00000003', ask: name, input: example.input }).success,
    ).toBe(true);
  });

  it('has an example of everything the Home box asks', () => {
    expect(Object.keys(BOX_ASK_EXAMPLES).sort()).toEqual(Object.keys(BOX_ASKS).sort());
  });

  it.each(PAIR_EXAMPLES)('pairing: $t fits', (frame) => {
    expect(PairFrame.safeParse(frame).success).toBe(true);
  });

  it('has an example of every pairing frame and every reason to refuse one', () => {
    expect(new Set(PAIR_EXAMPLES.map((f) => f.t))).toEqual(
      new Set(['pair_ready', 'pair_start', 'pair_share', 'pair_confirm', 'pair_done', 'pair_refused']),
    );
    const reasons = PAIR_EXAMPLES.flatMap((f) => (f.t === 'pair_refused' ? [f.reason] : [])).sort();
    expect(reasons).toEqual(PairRefused.options.map((o) => o.shape.reason.value).sort());
  });

  it('refuses a pairing with what Whombat needs to say why', () => {
    const refused = (frame: object) => PairFrame.safeParse({ t: 'pair_refused', ...frame }).success;
    expect(refused({ reason: 'too_many_tries', until: '2026-12-09T10:05:00+01:00' })).toBe(true);
    expect(refused({ reason: 'too_many_tries' })).toBe(false);
    expect(
      refused({ reason: 'unsupported_version', api: { major: 2, minor: 0 }, whoMustUpdate: 'whombat' }),
    ).toBe(true);
    expect(refused({ reason: 'unsupported_version', whoMustUpdate: 'whombat' })).toBe(false);
    expect(refused({ reason: 'unsupported_version', api: { major: 2, minor: 0 } })).toBe(false);
    expect(refused({ reason: 'sleepy' })).toBe(false);
  });

  it('uses prologues of its own, apart from each other and from Whombat’s app sessions', () => {
    const prologues = new Set([HOME_PAIR_PROLOGUE, HOME_LINK_PROLOGUE, 'whombat-secure-session/2']);
    expect(prologues.size).toBe(3);
  });

  it('says, from 1.2, which screen controls and the Home widgets it shows', () => {
    expect(Asker.parse(SCREEN_ASKER)).toEqual(SCREEN_ASKER);
    expect(Asker.safeParse({ ...SCREEN_ASKER, shows: ['server:kitchen'] }).success).toBe(false);
    // The one locked screen widgets are read as stays as it was.
    expect(Asker.safeParse({ who: 'screen', screen: 'screens', locked: true }).success).toBe(true);
  });

  it('welcomes a Whombat with what Home does', () => {
    const welcome = LINK_EXAMPLES.find((f) => f.t === 'welcome');
    for (const mode of ['watching', 'switching']) {
      expect(LinkFrame.safeParse({ ...welcome, homeBox: { version: '0.2.0', mode } }).success).toBe(true);
    }
    expect(LinkFrame.safeParse({ ...welcome, homeBox: { version: '0.2.0', mode: 'driving' } }).success).toBe(
      false,
    );
  });
});
