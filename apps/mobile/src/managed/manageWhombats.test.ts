/** Your Whombats on the phone: how a row opens here, what it offers, where a new name goes, and its menus. */
import {
  type ApplianceSummary,
  type HomeRow,
  homeRows,
  homeText,
  type KnownAppliance,
  type LinkAccount,
  linkHomeRow,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { describe, expect, it } from 'vitest';
import { appUrlForPath } from '../navigation/routes';
import { COMMUNITY_ORG } from './community';
import {
  accountInitial,
  accountMenuSpec,
  accountPickOf,
  changedName,
  LOOK_PATH,
  lastOpenedOf,
  mergeReach,
  NO_LINK_ACCOUNT,
  NO_REACH,
  nothingToList,
  phoneRowView,
  reachKey,
  renameAnswer,
  renameRoute,
  rowMenuSpec,
  rowOpenWay,
  rowPickOf,
  SETTINGS_PATH,
  type WhombatReach,
} from './manageWhombats';

const now = 1_790_000_000_000;
const s = now / 1000;
const box = (patch: Partial<LinkAccount['boxes'][number]> = {}): LinkAccount['boxes'][number] => ({
  device: 'dev_home',
  name: 'Home',
  state: 'on',
  since: s - 86_400,
  graceEndsAt: null,
  label: 'maple-otter-river',
  host: 'maple-otter-river.whombat.app',
  lastSeenAt: s - 600,
  ...patch,
});
const account = (boxes: LinkAccount['boxes']): LinkAccount => ({ ...NO_LINK_ACCOUNT, boxes });
const rec = (patch: Partial<KnownAppliance> = {}): KnownAppliance => ({
  device: 'dev_home',
  orgId: 'org_1',
  name: null,
  peerId: 'peer_home',
  pinSource: 'claim',
  enrolled: true,
  kitPending: false,
  ...patch,
});
const org = (patch: Partial<ApplianceSummary> = {}): ApplianceSummary => ({
  device: 'dev_old',
  orgId: 'org_1',
  name: 'Workshop',
  state: 'claimed',
  contentPeerId: 'peer_old',
  lastSeenAt: s - 30,
  revocationsPending: 0,
  ...patch,
});
const joined = (k: KnownAppliance) => k.orgId === COMMUNITY_ORG;
const rowsOf = (input: Partial<Parameters<typeof homeRows>[0]>) =>
  homeRows({ account: NO_LINK_ACCOUNT, lastOpened: null, now, ...input });
const only = (input: Partial<Parameters<typeof homeRows>[0]>): HomeRow => {
  const [row] = rowsOf(input);
  if (!row) throw new Error('no row');
  return row;
};
const reach = (patch: Partial<WhombatReach> = {}): WhombatReach => ({
  open: true,
  owner: true,
  burrow: 'home',
  ...patch,
});

describe('how a row opens on this phone', () => {
  it('a Link box this phone is let in to opens through the record it keeps, joined or the account’s', () => {
    const k = rec({
      orgId: COMMUNITY_ORG,
      device: 'peer_home',
      ownAddress: 'https://maple-otter-river.whombat.app/',
    });
    const row = only({ account: account([box()]), known: [k] });
    expect(rowOpenWay(row, joined)).toEqual({ kind: 'known', known: k });
  });
  it('a Link box this phone isn’t in opens the in-app Unlock sheet', () => {
    const row = only({ account: account([box()]) });
    expect(rowOpenWay(row, joined)).toEqual({
      kind: 'unlock',
      host: 'maple-otter-river.whombat.app',
      homebox: false,
    });
    const view = phoneRowView(row, undefined, joined);
    expect(view.actions).toMatchObject({
      open: false,
      letIn: false,
      unlock: true,
      claim: false,
      settings: false,
      remove: true,
    });
    expect(view.line).toEqual({ tone: 'ok', text: unifiedWords().signIn.lockedOnPhone });
  });
  it('a Whombat Home box in Link opens from its row: Unlock when locked, Home when joined, Claim when unclaimed', () => {
    const homeLink = box({
      device: 'dev_hb',
      name: 'Linden',
      kind: 'homebox',
      host: 'linden.whombat.app',
    });
    // Homes are listed apart (Your homes); a home's Link row opens the same way a Whombat's does.
    expect(homeRows({ account: account([homeLink]), hosted: [], known: [], lastOpened: null })).toEqual([]);
    const locked = linkHomeRow(homeLink, null, { now });
    expect(rowOpenWay(locked, joined)).toEqual({
      kind: 'unlock',
      host: 'linden.whombat.app',
      homebox: true,
    });
    expect(phoneRowView(locked, undefined, joined).actions).toMatchObject({
      open: false,
      unlock: true,
      claim: false,
    });
    const opened = linkHomeRow(homeLink, '12D3KooWHomeBox1', { now });
    expect(rowOpenWay(opened, joined)).toEqual({ kind: 'home', box: '12D3KooWHomeBox1' });
    expect(phoneRowView(opened, undefined, joined).actions).toMatchObject({
      open: true,
      unlock: false,
      claim: false,
    });
    const unclaimed = linkHomeRow({ ...homeLink, claimUrl: 'https://linden.whombat.app/c/abcdef' }, null, {
      now,
    });
    expect(rowOpenWay(unclaimed, joined)).toEqual({ kind: 'claimHome', device: 'dev_hb' });
    expect(phoneRowView(unclaimed, undefined, joined).actions).toMatchObject({
      open: false,
      unlock: false,
      claim: true,
    });
  });
  it('a Link box that isn’t reachable yet offers nothing to open', () => {
    const row = only({ account: account([box({ state: 'starting', host: null })]) });
    expect(rowOpenWay(row, joined)).toBeNull();
    expect(phoneRowView(row, undefined, joined).actions).toMatchObject({ open: false, letIn: false });
  });
  it('an older organization’s Whombat goes through the directory’s pin check, let in first when it isn’t', () => {
    const row = only({ hosted: [org()] });
    expect(rowOpenWay(row, joined)).toEqual({ kind: 'directory', appliance: row.appliance });
    expect(phoneRowView(row, undefined, joined).actions).toMatchObject({
      letIn: true,
      open: false,
      rename: true,
    });
    const inRow = only({ hosted: [org()], known: [rec({ device: 'dev_old' })] });
    expect(phoneRowView(inRow, undefined, joined).actions).toMatchObject({ open: true, letIn: false });
  });
  it('a pinned record of the account waits for its pairing; a joined one let out isn’t opened from here', () => {
    const pinned = rec({ enrolled: false });
    const row = only({ account: account([box({ state: 'off' })]), known: [pinned] });
    expect(rowOpenWay(row, joined)).toEqual({ kind: 'known', known: pinned });
    expect(phoneRowView(row, undefined, joined).actions.letIn).toBe(true);
    const out = rec({ enrolled: false, orgId: COMMUNITY_ORG });
    expect(rowOpenWay(only({ account: account([box({ state: 'off' })]), known: [out] }), joined)).toBeNull();
  });
  it('a retired one opens nothing and can only be forgotten', () => {
    const row = rowsOf({ hosted: [org({ state: 'retired' })], known: [rec({ device: 'dev_old' })] }).at(-1);
    if (!row) throw new Error('no row');
    expect(rowOpenWay(row, joined)).toBeNull();
    const view = phoneRowView(row, undefined, joined);
    expect(view.online).toBeNull();
    expect(view.actions).toEqual({
      open: false,
      letIn: false,
      unlock: false,
      claim: false,
      settings: false,
      rename: false,
      look: false,
      forget: true,
      remove: false,
    });
  });
});

describe('what a row says and offers', () => {
  it('“Online” only while the page holds a connection to it; its owner may rename it and change its look', () => {
    const row = only({ account: account([box()]), known: [rec()] });
    const open = phoneRowView(row, reach(), joined);
    expect(open.line).toEqual({ tone: 'ok', text: homeText().online });
    expect(open.online).toBe(true);
    expect(open.actions).toMatchObject({
      open: true,
      settings: true,
      rename: true,
      look: true,
      forget: true,
    });
    const away = phoneRowView(row, reach({ open: false, owner: null }), joined);
    expect(away.line.text).not.toBe(homeText().online);
    expect(away.actions).toMatchObject({ open: true, settings: true, rename: false, look: false });
  });
  it('what it said of its backups and updates, only while the connection is open', () => {
    const row = only({ account: account([box()]), known: [rec()] });
    const health = {
      backup: { state: 'failing' as const, lastGoodAt: null, awayFailing: false },
      update: { waiting: true, version: '0.400.0' },
    };
    expect(phoneRowView(row, reach({ health }), joined).health.map((h) => h.tone)).toEqual(['bad', 'mut']);
    expect(phoneRowView(row, reach({ open: false, health }), joined).health).toEqual([]);
    // A Whombat that said nothing shows nothing.
    expect(phoneRowView(row, reach(), joined).health).toEqual([]);
  });
  it('a member sees neither Rename nor Purpose and colour', () => {
    const row = only({ account: account([box()]), known: [rec()] });
    expect(phoneRowView(row, reach({ owner: false }), joined).actions).toMatchObject({
      rename: false,
      look: false,
    });
  });
});

describe('where a new name goes', () => {
  const linked = only({ account: account([box()]), known: [rec()] });
  it('to the box while it is reachable and the person owns it', () => {
    expect(renameRoute(linked, reach())).toEqual({ box: 'home', directory: false, refusal: null });
  });
  it('not reachable, or not the owner: why not', () => {
    expect(renameRoute(linked, undefined).refusal).toBe('away');
    expect(renameRoute(linked, reach({ owner: null })).refusal).toBe('away');
    expect(renameRoute(linked, reach({ owner: false })).refusal).toBe('owners');
    expect(renameRoute(linked, reach({ burrow: null })).refusal).toBe('failed');
  });
  it('an older organization’s Whombat is named in its directory, and on the box too when it can be', () => {
    const away = only({ hosted: [org()] });
    expect(renameRoute(away, undefined)).toEqual({ box: null, directory: true, refusal: null });
    const reached = only({ hosted: [org()], known: [rec({ device: 'dev_old' })] });
    expect(renameRoute(reached, reach())).toEqual({ box: 'home', directory: true, refusal: null });
  });
  it('reads the box’s answer: taken, not the owner’s to change, or failed', () => {
    expect(renameAnswer({ status: 'ok' })).toBeNull();
    expect(renameAnswer({ status: 'blocked' })).toBe('owners');
    expect(renameAnswer({ status: 'pending_approval' })).toBe('failed');
    expect(renameAnswer({ error: { status: 403 } })).toBe('owners');
    expect(renameAnswer({ error: new Error('lost') })).toBe('failed');
  });
  it('the same name saves nothing; a new one is trimmed', () => {
    expect(changedName(' Home ', 'Home')).toBeNull();
    expect(changedName(' Office ', 'Home')).toBe('Office');
  });
});

describe('the menus', () => {
  const ids = (spec: ReturnType<typeof rowMenuSpec>) => spec?.sections.map((g) => g.map((i) => i.id));
  it('a row’s ⋯ holds only what it offers, Remove last and red', () => {
    const all = rowMenuSpec('Home', { rename: true, look: true, forget: true, remove: true });
    expect(ids(all)).toEqual([
      ['rename', 'look'],
      ['forget', 'remove'],
    ]);
    expect(all?.sections[1]?.[1]?.destructive).toBe(true);
    // Remove says what it ends.
    expect(all?.sections[1]?.[1]?.subtitle).toBe(homeText('en').removeMeta);
    expect(all?.title).toBe('Home');
    expect(ids(rowMenuSpec('Home', { rename: false, look: false, forget: false, remove: true }))).toEqual([
      ['remove'],
    ]);
    expect(rowMenuSpec('Home', { rename: false, look: false, forget: false, remove: false })).toBeNull();
    expect(rowPickOf('look')).toBe('look');
    expect(rowPickOf('open')).toBeNull();
  });
  it('the account’s menu: Account and billing only where the phone may show it, then Sign out', () => {
    const ids = (billing: boolean) =>
      accountMenuSpec('pat@example.com', { billing }).sections.map((g) => g.map((i) => i.id));
    expect(ids(true)).toEqual([['account'], ['signOut']]);
    expect(ids(false)).toEqual([['signOut']]);
    expect(accountPickOf('signOut')).toBe('signOut');
    expect(accountPickOf('delete')).toBeNull();
  });
  it('Settings and Purpose and colour open the Whombat’s own pages', () => {
    expect(appUrlForPath(SETTINGS_PATH)).toBe('whombat://settings');
    expect(appUrlForPath(LOOK_PATH)).toBe('whombat://settings/help');
  });
});

describe('the page', () => {
  it('looks nearby only when there is nothing at all to list', () => {
    expect(nothingToList(null, [], [])).toBe(false);
    expect(nothingToList(NO_LINK_ACCOUNT, [org({ state: 'retired' })], [])).toBe(true);
    expect(nothingToList(account([box()]), [], [])).toBe(false);
    expect(nothingToList(NO_LINK_ACCOUNT, [], [rec()])).toBe(false);
    expect(nothingToList(NO_LINK_ACCOUNT, [], [rec({ enrolled: false })])).toBe(true);
  });
  it('the one opened last: a joined one while it is set, else the account’s', () => {
    expect(lastOpenedOf('peer_home', 'dev_old')).toBe('peer_home');
    expect(lastOpenedOf(null, 'dev_old')).toBe('dev_old');
  });
  it('holds a connection to each Whombat let in here, anew when its key changes', () => {
    const a = rec();
    expect(reachKey([a, rec({ device: 'dev_x', enrolled: false })])).toBe(reachKey([a]));
    expect(reachKey([rec({ peerId: 'peer_new' })])).not.toBe(reachKey([a]));
  });
  it('a reach that didn’t change keeps its object', () => {
    const all = { dev_home: { ...NO_REACH, open: true } };
    expect(mergeReach(all, 'dev_home', { open: true })).toBe(all);
    expect(mergeReach(all, 'dev_home', { owner: true }).dev_home).toMatchObject({
      open: true,
      owner: true,
      burrow: null,
    });
  });
  it('the account’s initial: its name, else its email', () => {
    expect(accountInitial({ email: 'pat@example.com', name: null })).toBe('P');
    expect(accountInitial({ email: 'pat@example.com', name: 'éva' })).toBe('É');
  });
});
