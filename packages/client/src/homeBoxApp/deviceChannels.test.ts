/**
 * Channel review in words (Home API 2.25, `devices.channels`): only the owner sees it, and only connected at home or
 * on the box's own Link may they choose; a value Home only guesses at never counts as written; ties offer each
 * claimant and undoing a choice; a held routine's next steps go to pages that exist; a preview's token goes once, to the
 * box and call that gave it, while it holds.
 */
import type { ChannelApproval, ChannelRow, WriterPreview, WriterTie } from '@whombat/home-api/v2';
import {
  CHANNEL_EXAMPLES,
  CHANNEL_REFS,
  CHANNEL_ROWS,
  CHANNEL_SUMMARY,
  CHANNEL_TIES,
  SETUP_TOKENS,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HomeSetupHeld,
  homeApprovalView,
  homeChannelRowView,
  homeChannelSetupMayAsk,
  homeChannelSetupOffered,
  homeChannelSummaryView,
  homeChannelsInput,
  homeSetupAccess,
  homeSetupConfirmInput,
  homeSetupNoneText,
  homeSetupReadOnlyText,
  homeTieView,
  homeWriterPreviewInput,
  homeWriterPreviewView,
  homeWriterSavedText,
} from './deviceChannels';

/** The examples are read-only literals; the views take what a call answers. */
const plain = <T>(x: unknown): T => structuredClone(x) as T;

const V25 = { major: 2, minor: 25 } as const;
const V24 = { major: 2, minor: 24 } as const;
const OWNER_HOME = { role: 'owner', route: 'home_network', connected: true } as const;
const fresh = (checked = Date.now() - 1000) => ({
  status: 'summary',
  summary: { ...CHANNEL_SUMMARY, checked: new Date(checked).toISOString() },
});

describe('who sees it and who chooses', () => {
  it('offers the way in only to the owner of a box that has it', () => {
    expect(homeChannelSetupOffered(V25, 'owner')).toBe(true);
    expect(homeChannelSetupOffered(V24, 'owner')).toBe(false);
    expect(homeChannelSetupOffered({ major: 3, minor: 0 }, 'owner')).toBe(false);
    for (const role of ['admin', 'member', null] as const)
      expect(homeChannelSetupOffered(V25, role)).toBe(false);
  });

  it('asks only for the owner, connected over the home network or the box’s own Link', () => {
    expect(homeChannelSetupMayAsk(OWNER_HOME)).toBe(true);
    expect(homeChannelSetupMayAsk({ ...OWNER_HOME, route: 'own_link' })).toBe(true);
    expect(homeChannelSetupMayAsk({ ...OWNER_HOME, route: 'whombat' })).toBe(false);
    expect(homeChannelSetupMayAsk({ ...OWNER_HOME, route: null })).toBe(false);
    expect(homeChannelSetupMayAsk({ ...OWNER_HOME, connected: false })).toBe(false);
    expect(homeChannelSetupMayAsk({ ...OWNER_HOME, role: 'admin' })).toBe(false);
  });

  it('lets the owner choose on a fresh summary at home', () => {
    const now = Date.now();
    const access = homeSetupAccess('devices.channels', V25, fresh(now - 1000), now, OWNER_HOME);
    expect(access).toMatchObject({ view: 'shown', current: true, choose: true, readOnly: null });
  });

  it('only reads a summary older than two minutes, and says so', () => {
    const now = Date.now();
    const access = homeSetupAccess('devices.channels', V25, fresh(now - 121_000), now, OWNER_HOME);
    expect(access).toMatchObject({ view: 'shown', current: false, choose: false, readOnly: 'stale' });
    if (access.view !== 'shown') throw new Error('shown');
    expect(homeSetupReadOnlyText(access)).toBeTruthy();
  });

  it('keeps showing what it read at home while offline, without choices', () => {
    const now = Date.now();
    const access = homeSetupAccess('devices.channels', V25, fresh(now - 1000), now, {
      ...OWNER_HOME,
      connected: false,
    });
    expect(access).toMatchObject({ view: 'shown', choose: false, readOnly: 'offline' });
  });

  it('shows nothing below 2.25, to anyone but the owner, or through a Whombat', () => {
    const now = Date.now();
    expect(homeSetupAccess('devices.channels', V24, fresh(), now, OWNER_HOME)).toEqual({ view: 'older' });
    expect(homeSetupAccess('devices.channels', V25, fresh(), now, { ...OWNER_HOME, role: 'admin' })).toEqual({
      view: 'closed',
      why: 'role',
    });
    expect(homeSetupAccess('devices.channels', V25, fresh(), now, { ...OWNER_HOME, role: null })).toEqual({
      view: 'closed',
      why: 'role',
    });
    expect(
      homeSetupAccess('devices.channels', V25, fresh(), now, { ...OWNER_HOME, route: 'whombat' }),
    ).toEqual({ view: 'closed', why: 'route' });
  });

  it('says why nothing shows: a summary from this device’s future, a broken answer, nothing read offline', () => {
    const now = Date.now();
    const future = homeSetupAccess('devices.channels', V25, fresh(now + 60_000), now, OWNER_HOME);
    expect(future).toEqual({ view: 'unavailable', why: 'future' });
    expect(homeSetupAccess('devices.channels', V25, { status: 'summary' }, now, OWNER_HOME)).toEqual({
      view: 'unavailable',
      why: 'answer',
    });
    expect(homeSetupAccess('devices.channels', V25, null, now, { ...OWNER_HOME, connected: false })).toEqual({
      view: 'unavailable',
      why: 'offline',
    });
    const texts = new Set(
      [
        { view: 'older' } as const,
        { view: 'closed', why: 'role' } as const,
        { view: 'closed', why: 'route' } as const,
        { view: 'unavailable', why: 'future' } as const,
        { view: 'unavailable', why: 'offline' } as const,
      ].map((a) => homeSetupNoneText(a)),
    );
    expect(texts.size).toBe(5);
  });
});

describe('the summary and the values', () => {
  it('counts each writer state, and warns only when a tie waits', () => {
    const view = homeChannelSummaryView(CHANNEL_SUMMARY);
    expect(view.stats.map((s) => [s.stat, s.count, s.warn])).toEqual([
      ['writes', 14, false],
      ['read_only', 6, false],
      ['secondary', 2, false],
      ['tie', 1, true],
    ]);
    expect(view.held).toBe(2);
    expect(view.counts.length).toBeGreaterThan(0);
  });

  it('never counts a guess from Bring in as written, and asks for a look', () => {
    const view = homeChannelRowView(plain<ChannelRow>(CHANNEL_ROWS.studyGuess));
    expect(view.writes).toBe(false);
    expect(view.attention).toBe(true);
    expect(homeChannelRowView(plain<ChannelRow>(CHANNEL_ROWS.kitchenWrites)).writes).toBe(true);
  });

  it('tells a multi-gang device’s outputs apart, and names the record another writes it through', () => {
    const chosen = homeChannelRowView(plain<ChannelRow>(CHANNEL_ROWS.hallChosen));
    const notChosen = homeChannelRowView(plain<ChannelRow>(CHANNEL_ROWS.hallNotChosen), {
      names: new Map([[CHANNEL_ROWS.hallChosen.device, 'Hall switch']]),
    });
    expect(chosen.gang).toContain('2');
    expect(chosen.writes).toBe(true);
    expect(notChosen.writes).toBe(false);
    expect(notChosen.writerLine).toContain('Hall switch');
  });

  it('marks a tie’s copies as needing the owner, and nobody writes them', () => {
    for (const row of plain<ChannelRow[]>([CHANNEL_ROWS.landingTie, CHANNEL_ROWS.landingCopy])) {
      const view = homeChannelRowView(row);
      expect(view.writes).toBe(false);
      expect(view.tie).toBe(CHANNEL_REFS.landingTie);
      expect(view.tone).toBe('warn');
    }
  });

  it('reads the values with only the filters set, as the contract takes them', () => {
    expect(homeChannelsInput({})).toEqual({ action: 'channels', limit: 50 });
    expect(homeChannelsInput({ writer: 'tie', attention: true }, 'cursor-1')).toEqual({
      action: 'channels',
      limit: 50,
      writer: 'tie',
      attention: true,
      after: 'cursor-1',
    });
  });
});

describe('ties and held routines', () => {
  it('offers each claimant of a waiting tie, and nothing to undo', () => {
    const view = homeTieView(plain<WriterTie>(CHANNEL_TIES.landing));
    expect(view.state).toBe('waiting');
    expect(view.claimants.length).toBeGreaterThanOrEqual(2);
    for (const c of view.claimants) expect(c.choice?.choose).toEqual({ kind: 'confirm', device: c.device });
    expect(view.revoke).toBeNull();
  });

  it('offers the other claimant and undoing the choice when one stands', () => {
    const view = homeTieView(plain<WriterTie>(CHANNEL_TIES.hall));
    const chosen = view.claimants.filter((c) => c.chosen);
    expect(chosen).toHaveLength(1);
    expect(chosen[0]?.choice).toBeNull();
    expect(view.claimants.filter((c) => c.choice !== null)).toHaveLength(view.claimants.length - 1);
    expect(view.revoke?.choose).toEqual({ kind: 'revoke' });
    expect(view.line).toContain('Mara Okafor');
  });

  it('previews a choice at the revision the owner saw, and nothing of the hardware rides along', () => {
    expect(
      homeWriterPreviewInput(CHANNEL_REFS.landingTie, 41, { kind: 'confirm', device: 'landing-lamp' }),
    ).toEqual(CHANNEL_EXAMPLES.writerPreview.input);
    expect(() =>
      homeWriterPreviewInput(CHANNEL_REFS.landingTie, 41, {
        kind: 'confirm',
        device: 'landing-lamp',
        ieee: '0x00158d0001a2b3c4',
      } as never),
    ).toThrow();
  });

  it('gives each held routine its reasons and next steps on existing pages', () => {
    const [first] = CHANNEL_EXAMPLES.approvals.output.approvals;
    if (!first) throw new Error('an approval');
    const view = homeApprovalView(plain<ChannelApproval>(first));
    expect(view.values.length).toBe(first.values.length);
    for (const step of view.next)
      expect(['devices.channels', 'rules.check', 'rules.workshop', 'rules.switch', 'discovery']).toContain(
        step.call,
      );
  });
});

describe('the owner’s preview and confirmation', () => {
  it('says who switches each value after the choice, and which routines it holds', () => {
    const view = homeWriterPreviewView(plain<WriterPreview>(CHANNEL_EXAMPLES.writerPreview.output), {
      names: new Map([['landing-lamp', 'Landing lamp']]),
    });
    expect(view.title).toContain('Landing lamp');
    expect(view.values.filter((v) => v.writes).map((v) => v.value)).toEqual([
      'landing-lamp.on',
      'landing-lamp.level',
    ]);
    expect(view.rules.map((r) => r.effect)).toEqual(['held']);
    expect(view.noRules).toBeNull();
  });

  it('sends a token only to the box and call that gave it, while it holds', () => {
    const now = Date.now();
    const held: HomeSetupHeld = {
      box: 'box-a',
      call: 'devices.channels',
      confirm: SETUP_TOKENS.landing,
      expires: new Date(now + 60_000).toISOString(),
      request: 'rq_landing_writer_1',
      revision: 41,
    };
    expect(homeSetupConfirmInput(held, { box: 'box-a', call: 'devices.channels' }, now)).toEqual({
      action: 'writer.confirm',
      confirm: SETUP_TOKENS.landing,
      request: 'rq_landing_writer_1',
    });
    expect(homeSetupConfirmInput(held, { box: 'box-b', call: 'devices.channels' }, now)).toBeNull();
    expect(homeSetupConfirmInput(held, { box: 'box-a', call: 'push.setup' }, now)).toBeNull();
    expect(homeSetupConfirmInput(held, { box: 'box-a', call: 'devices.channels' }, now + 61_000)).toBeNull();
    expect(homeSetupConfirmInput(null, { box: 'box-a', call: 'devices.channels' }, now)).toBeNull();
  });

  it('says a confirmation answered again as already done, and an undone choice as undone', () => {
    const saved = plain<{ again: boolean; tie: WriterTie }>(CHANNEL_EXAMPLES.writerConfirm.output);
    const again = homeWriterSavedText(plain(CHANNEL_EXAMPLES.writerConfirmAgain.output), null);
    const first = homeWriterSavedText(saved, { kind: 'confirm', device: 'landing-lamp' });
    expect(first).not.toBe(again);
    const undone = homeWriterSavedText({ again: false, tie: { ...saved.tie, chosen: null } } as never, {
      kind: 'revoke',
    });
    expect(undone).not.toBe(first);
  });

  it('has words in Dutch for every view it makes', () => {
    const nl = { locale: 'nl' };
    expect(homeChannelSummaryView(CHANNEL_SUMMARY, nl).title).not.toBe(
      homeChannelSummaryView(CHANNEL_SUMMARY).title,
    );
    expect(homeTieView(plain<WriterTie>(CHANNEL_TIES.hall), nl).revoke?.label).not.toBe(
      homeTieView(plain<WriterTie>(CHANNEL_TIES.hall)).revoke?.label,
    );
  });
});
