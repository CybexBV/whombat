/**
 * Backups as two places (design-handoff backup-places): the summary's title follows how many places keep the backups
 * and yields to anything wrong; the main place's card and the copy away from home's card carry what the old top card's
 * chips and line said; the open slot offers Link only while it is offered; the other places fold into one row. Facts,
 * not sentences.
 */
import type { BackupOffsite, BackupPolicy, BackupServiceStatus } from '@whombat/protocol/session';
import { BACKUP_KEEP_YEAR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { BackupPlacesList } from '../session/managed-ops';
import {
  awayCardButtons,
  awayNeedsYou,
  backupAwayCard,
  backupCardsText,
  backupHomeCard,
  backupOfferCard,
  backupOthers,
  backupSummary,
  homeCardChange,
} from './backup-cards';
import { backupHero } from './backup-options';
import { type BackupPlaceRow, backupPlaceRows } from './backup-places';

const W = backupCardsText('en');
const now = new Date(2026, 10, 4, 17, 0);
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

const status = (over: Partial<BackupServiceStatus> = {}): BackupServiceStatus =>
  ({
    kind: 'whombat.backup-status/1',
    state: 'protected',
    protected: true,
    destination: {
      configured: true,
      kind: 'rest',
      display: 'rest:http://192.168.1.40:8747/',
      appendOnly: 'verified',
    },
    lastSuccess: { at: hoursAgo(2) },
    lastFailure: null,
    lastAttemptOk: true,
    coverage: [],
    recoverability: { lastDrill: { at: hoursAgo(30), ok: true } },
    kitGeneration: 2,
    running: null,
    updatedAt: now.toISOString(),
    ...over,
  }) as BackupServiceStatus;

const policy = { frequency: '6h', timeZone: 'Europe/Amsterdam', keep: BACKUP_KEEP_YEAR } as BackupPolicy;

const copy = (over: Partial<BackupOffsite> = {}): BackupOffsite => ({
  provider: 'link',
  display: 'Whombat Link',
  endpoint: '',
  bucket: '',
  folder: '',
  region: null,
  state: 'ok',
  configuredAt: '2026-11-20T10:00:00Z',
  lastCopyAt: hoursAgo(8),
  newestInCopyAt: hoursAgo(8),
  newestBackupAt: hoursAgo(2),
  backupsInCopy: 12,
  failedAttempts: 0,
  lastFailure: null,
  nextTryAt: null,
  lastClearedAt: null,
  link: { quotaBytes: 50_000_000_000, usedBytes: 12_300_000_000, readOnly: false, deleteAt: null },
  ...over,
});

const bucket = (over: Partial<BackupOffsite> = {}) =>
  copy({
    provider: 'b2',
    display: 's3.eu-central-003.backblazeb2.com/my-backups/box',
    endpoint: 's3.eu-central-003.backblazeb2.com',
    bucket: 'my-backups',
    folder: 'box',
    link: undefined,
    ...over,
  });

const places: BackupPlacesList = {
  currentPlaceId: 'srv:blackbox',
  places: [
    {
      id: 'srv:blackbox',
      name: 'blackbox',
      kind: 'unraid',
      state: 'in_use',
      address: '192.168.1.40',
      byHand: false,
      locations: [],
      location: null,
    },
    {
      id: 'srv:falcon',
      name: 'the-falcon',
      kind: 'linux',
      state: 'ready',
      address: null,
      byHand: false,
      locations: [],
      location: null,
    },
    {
      id: 'con:ds',
      name: 'DiskStation',
      kind: 'synology',
      state: 'manage_first',
      address: null,
      byHand: false,
      locations: [],
      location: null,
    },
  ],
} as unknown as BackupPlacesList;

const list = {
  checkpoints: [{ createdAt: hoursAgo(2) }, { createdAt: hoursAgo(400) }],
  space: { usedBytes: 6_200_000_000, freeBytes: 1_900_000_000_000 },
} as never;

const hero = (over: Partial<Parameters<typeof backupHero>[0]> = {}) =>
  backupHero({ status: status(), policy, list, placeName: 'blackbox', now, ...over });

describe('the summary', () => {
  it('says how many places keep the backups while all is well', () => {
    const two = backupSummary({ hero: hero(), status: status(), offsite: copy(), atHome: true, now });
    expect(two).toMatchObject({ title: W.summary.twoPlaces, tone: 'ok' });
    expect(backupSummary({ hero: hero(), status: status(), offsite: null, atHome: true, now }).title).toBe(
      W.summary.atHome,
    );
    // A copy that hasn't copied anything yet isn't a second place yet.
    const first = copy({ state: 'first', lastCopyAt: null, backupsInCopy: 0 });
    expect(backupSummary({ hero: hero(), status: status(), offsite: first, atHome: true, now }).title).toBe(
      W.summary.atHome,
    );
    // A bucket as the main place isn't “at home”: the hero's own title stays.
    const h = hero();
    expect(backupSummary({ hero: h, status: status(), offsite: null, atHome: false, now }).title).toBe(
      h.title,
    );
  });

  it('turns to the copy away from home when that needs the person, with when it last copied', () => {
    const failing = copy({ state: 'failing', lastFailure: { at: hoursAgo(1), step: 'full' } });
    const s = backupSummary({ hero: hero(), status: status(), offsite: failing, atHome: true, now });
    expect(s).toMatchObject({ title: W.summary.awayNeedsYou, tone: 'warn', shield: 'away' });
    expect(s.ticks.find((t) => t.key === 'away')).toMatchObject({ tone: 'warn' });
    const readOnly = copy({ link: { quotaBytes: 1, usedBytes: 1, readOnly: true, deleteAt: null } });
    expect(awayNeedsYou(readOnly)).toBe(true);
    expect(awayNeedsYou(copy())).toBe(false);
  });

  it('isn’t “safe” while the last backup left something out or no passkey opens the backups yet', () => {
    const leftOut = hero({ summary: { incomplete: { servers: true } } as never });
    expect(backupSummary({ hero: leftOut, status: status(), offsite: copy(), atHome: true, now }).title).toBe(
      leftOut.title,
    );
    const noPasskey = hero({ summary: { bringBack: { state: 'needs_passkey', passkeys: 0 } } as never });
    expect(noPasskey.askPasskey).toBe(true);
    expect(backupSummary({ hero: noPasskey, status: status(), offsite: null, atHome: true, now }).title).toBe(
      noPasskey.title,
    );
  });

  it('keeps anything wrong at the main place as its title', () => {
    const failing = hero({
      status: status({ state: 'failing', lastFailure: { reason: 'NAS off' } as never }),
    });
    const s = backupSummary({ hero: failing, status: status(), offsite: copy(), atHome: true, now });
    expect(s).toMatchObject({ title: failing.title, tone: 'bad', shield: 'failing' });
    const running = hero({ running: true });
    expect(
      backupSummary({ hero: running, status: status(), offsite: copy(), atHome: true, now }).shield,
    ).toBe('running');
  });

  it('ticks the way back and the weekly check', () => {
    const h = hero({ summary: { bringBack: { state: 'ready', passkeys: 1 } } as never });
    const s = backupSummary({ hero: h, status: status(), offsite: copy(), atHome: true, now });
    expect(s.ticks.map((t) => [t.key, t.tone])).toEqual([
      ['wayBack', 'ok'],
      ['check', 'ok'],
    ]);
    const bad = status({ recoverability: { lastDrill: { at: hoursAgo(30), ok: false } } as never });
    expect(backupSummary({ hero: h, status: bad, offsite: null, atHome: true, now }).ticks[1]?.tone).toBe(
      'bad',
    );
  });
});

describe('the main place’s card', () => {
  it('names the place on the network, how often, how long, its space and its backups', () => {
    const card = backupHomeCard({
      hero: hero(),
      status: status(),
      policy,
      list,
      places,
      placeName: 'blackbox',
      now,
    });
    expect(card).toMatchObject({
      atHome: true,
      placeId: 'srv:blackbox',
      name: 'blackbox',
      mark: { logo: 'unraid' },
    });
    expect(card?.kicker).toBe(W.kicker.home);
    expect(card?.sub).toContain('Unraid');
    expect(card?.state.dot).toBe('ok');
    expect(card?.facts.map((f) => f.icon)).toEqual(['repeat', 'history']);
    expect(card?.facts[0]?.text).toContain('Every 6 hours');
    expect(card?.meter?.fraction).toBeGreaterThan(0);
    expect(card?.meter?.fraction).toBeLessThan(0.01);
    expect(card?.count).toBe(W.backups(2));
  });

  it('is the main place, not home, for a bucket; the disk is at home', () => {
    const s3 = status({
      destination: { configured: true, kind: 's3', display: 's3:https://s3.example.com/b' },
    });
    const card = backupHomeCard({
      hero: hero(),
      status: s3,
      policy,
      list,
      places: null,
      placeName: 's3.example.com',
    });
    expect(card).toMatchObject({ atHome: false, placeId: null, mark: { icon: 'bucket' }, sub: W.kind.s3 });
    const disk = status({ destination: { configured: true, kind: 'disk', display: 'disk:' } });
    expect(
      backupHomeCard({ hero: hero(), status: disk, policy, list, places: null, placeName: 'USB' })?.atHome,
    ).toBe(true);
  });

  it('carries the main place’s trouble on its dot, and nothing without a place', () => {
    const behind = hero({ status: status({ state: 'stale' }) });
    const card = backupHomeCard({
      hero: behind,
      status: status(),
      policy,
      list,
      places,
      placeName: 'blackbox',
    });
    expect(card?.state.dot).toBe('warn');
    expect(
      backupHomeCard({ hero: hero(), status: null, policy, list, places: null, placeName: null }),
    ).toBeNull();
  });
});

describe('the copy away from home’s card', () => {
  it('at Whombat Link: once a day, its own keep, the account’s space, and the arrow’s note', () => {
    const card = backupAwayCard(copy(), { policy, linkAvailable: true });
    expect(card).toMatchObject({ atLink: true, mark: { logo: 'whombat' }, trouble: false, canCopy: true });
    expect(card.state.dot).toBe('ok');
    expect(card.facts.map((f) => f.text)).toEqual([W.away.daily, W.away.linkKeeps]);
    expect(card.meter?.fraction).toBeCloseTo(0.246, 2);
    expect(card.count).toBe(W.copies(12));
    expect(card.flow).toBe(W.flow.daily);
  });

  it('in a bucket: after each backup, kept like the main place, no meter', () => {
    const card = backupAwayCard(bucket(), { policy });
    expect(card).toMatchObject({
      atLink: false,
      mark: { logo: 'backblaze' },
      meter: null,
      sub: 'my-backups/box',
    });
    expect(card.facts[0]?.text).toBe(W.away.afterEach);
    expect(card.facts).toHaveLength(2);
    expect(card.flow).toBe(W.flow.afterEach);
  });

  it('full or read-only: amber, why, and no arrow note', () => {
    const full = backupAwayCard(copy({ state: 'failing', lastFailure: { at: hoursAgo(1), step: 'full' } }));
    expect(full).toMatchObject({ trouble: true, flow: null });
    expect(full.state.dot).toBe('warn');
    expect(full.problem).toBeTruthy();
    const ended = backupAwayCard(
      copy({ link: { quotaBytes: 1, usedBytes: 1, readOnly: true, deleteAt: '2027-01-09T00:00:00Z' } }),
      { linkAvailable: true },
    );
    expect(ended).toMatchObject({ trouble: true, readOnly: true, canCopy: false, turnOn: true });
    expect(ended.kept).toContain('9');
    expect(ended.facts[0]?.text).toBe(W.away.nothingNew);
  });

  it('says when the first copy is on its way, or there is nothing to copy yet', () => {
    expect(backupAwayCard(copy({ state: 'first', lastCopyAt: null })).state).toEqual({
      text: W.away.first,
      dot: 'mut',
    });
    expect(backupAwayCard(copy({ state: 'first', lastCopyAt: null, newestBackupAt: null })).state.text).toBe(
      W.away.empty,
    );
  });
});

describe('the open slot and the other places', () => {
  it('offers Whombat Link only while it is offered, and own storage always', () => {
    const offered = backupOfferCard({
      placeName: 'blackbox',
      link: { available: true, on: false, quotaBytes: 50_000_000_000, usedBytes: null },
    });
    expect(offered.lead).toContain('blackbox');
    expect(offered.link?.meta).toContain('50');
    expect(backupOfferCard({ placeName: null, link: null }).link).toBeNull();
    const on = backupOfferCard({
      placeName: 'blackbox',
      link: { available: true, on: true, quotaBytes: 50_000_000_000, usedBytes: 12_300_000_000 },
    });
    expect(on.link?.meta).toContain('12.3');
  });

  it('folds the places that don’t keep the backups into one row', () => {
    const others = backupOthers(backupPlaceRows(places));
    expect(others?.title).toBe(W.others.title(2));
    expect(others?.names).toContain('the-falcon');
    expect(others?.names).not.toContain('blackbox');
    expect(others?.marks).toEqual(['server', 'synology']);
    expect(
      backupOthers(backupPlaceRows({ currentPlaceId: 'srv:blackbox', places: [places.places[0]] } as never)),
    ).toBeNull();
  });
});

const buttons = (over: Partial<Parameters<typeof awayCardButtons>[0]> = {}) => ({
  atLink: false,
  canCopy: true,
  readOnly: false,
  trouble: false,
  turnOn: false,
  ...over,
});

describe('the copy away from home’s buttons', () => {
  it('copies now while it works, with Use Whombat Link only for a bucket while Link is offered', () => {
    expect(awayCardButtons(buttons(), { canAsk: true, linkAvailable: true })).toEqual({
      main: 'copyNow',
      menu: ['change', 'useLink', 'remove'],
    });
    expect(awayCardButtons(buttons({ atLink: true }), { canAsk: true, linkAvailable: true }).menu).toEqual([
      'change',
      'remove',
    ]);
    expect(awayCardButtons(buttons(), { canAsk: true, linkAvailable: false }).menu).not.toContain('useLink');
  });

  it('asks the assistant when it fails, and keeps Copy now in the menu', () => {
    const failing = buttons({ trouble: true });
    expect(awayCardButtons(failing, { canAsk: true, linkAvailable: false })).toEqual({
      main: 'whatCanIDo',
      menu: ['copyNow', 'change', 'remove'],
    });
    // Without an assistant to ask, Copy now stays the button.
    expect(awayCardButtons(failing, { canAsk: false, linkAvailable: false }).main).toBe('copyNow');
  });

  it('turns Link Backup on again for a read-only copy, and offers no copying there', () => {
    const ended = buttons({ atLink: true, readOnly: true, trouble: true, canCopy: false, turnOn: true });
    expect(awayCardButtons(ended, { canAsk: true, linkAvailable: true })).toEqual({
      main: 'turnOn',
      menu: ['change', 'remove'],
    });
    const notOffered = { ...ended, turnOn: false };
    expect(awayCardButtons(notOffered, { canAsk: true, linkAvailable: false }).main).toBeNull();
  });

  it('leaves Copy now out of the menu while a copy is on its way', () => {
    expect(
      awayCardButtons(buttons({ trouble: true, canCopy: false }), { canAsk: true, linkAvailable: false })
        .menu,
    ).toEqual(['change', 'remove']);
  });
});

describe('the main place’s Change', () => {
  const row = (action: BackupPlaceRow['action']): BackupPlaceRow => ({
    id: 'srv:blackbox',
    name: 'blackbox',
    kind: 'unraid',
    mark: 'unraid',
    line: '',
    action,
    current: true,
  });

  it('chooses where on the place in use, else unfolds the other places, else offers nothing', () => {
    expect(homeCardChange(row({ kind: 'change', label: 'Change' }), true)).toBe('where');
    expect(homeCardChange(row(null), true)).toBe('others');
    expect(homeCardChange(null, true)).toBe('others');
    expect(homeCardChange(row(null), false)).toBeNull();
  });
});
