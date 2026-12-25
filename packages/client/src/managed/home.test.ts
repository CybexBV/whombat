import { describe, expect, it } from 'vitest';
import type { ApplianceSummary, LinkAccount } from './control';
import {
  boxHasAccount,
  boxMenuRows,
  homePlanLine,
  homeRowActions,
  homeRowLine,
  homeRows,
  LINK_QUIET_S,
  linkWhombatLine,
} from './home';
import { whombatLinkText } from './link';
import type { KnownAppliance } from './registry';

const now = 1_790_000_000_000;
const s = now / 1000;
const box = (patch: Partial<LinkAccount['boxes'][number]> = {}): LinkAccount['boxes'][number] => ({
  device: 'dev_home',
  name: 'Home',
  state: 'on',
  since: s - 86_400,
  graceEndsAt: null,
  label: 'maple-otter-river',
  host: 'maple-otter-river.box.whombat.app',
  lastSeenAt: s - 600,
  ...patch,
});
const account = (boxes: LinkAccount['boxes']): LinkAccount => ({
  plan: {
    state: 'active',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialAvailable: false,
    boxes: boxes.length,
    discount: { percentOff: 100, endsAt: null, code: null },
  },
  boxes,
});

describe('a Whombat’s line', () => {
  it('on and heard from lately: its address says it, and it opens', () => {
    expect(linkWhombatLine(box(), now)).toEqual({ tone: 'ok', text: null, opens: true });
  });
  it('quiet for hours says since when and still opens; never “Online”', () => {
    const line = linkWhombatLine(box({ lastSeenAt: s - LINK_QUIET_S - 3600 }), now);
    expect(line.tone).toBe('mut');
    expect(line.text).toMatch(/^Not heard from since \d+ hours ago$/);
    expect(line.opens).toBe(true);
  });
  it('getting its address, off and ended don’t open', () => {
    expect(linkWhombatLine(box({ state: 'starting', host: null }), now).opens).toBe(false);
    expect(linkWhombatLine(box({ state: 'on', host: null }), now).opens).toBe(false);
    expect(linkWhombatLine(box({ state: 'off' }), now).opens).toBe(false);
    expect(linkWhombatLine(box({ state: 'ended' }), now)).toMatchObject({ tone: 'bad', opens: false });
  });
  it('in its last week: until when where known, and it opens', () => {
    expect(linkWhombatLine(box({ state: 'grace', graceEndsAt: s + 3 * 86_400 }), now).text).toMatch(/^Ends /);
    expect(
      linkWhombatLine({ state: 'grace', host: 'a.box.whombat.app', lastSeenAt: null }, now).text,
    ).toBeNull();
  });
});

describe('the home’s rows', () => {
  it('the one opened last first, tagged only among several', () => {
    const a = account([
      box(),
      box({ device: 'dev_studio', name: 'Studio', host: 'cedar-lark-meadow.box.whombat.app' }),
    ]);
    const rows = homeRows({ account: a, lastOpened: 'dev_studio', now });
    expect(rows.map((r) => r.device)).toEqual(['dev_studio', 'dev_home']);
    expect(rows.map((r) => r.openedLast)).toEqual([true, false]);
    expect(rows[0]?.open).toEqual({ kind: 'unlock', host: 'cedar-lark-meadow.box.whombat.app' });
    expect(rows[0]?.locked).toBe(true);
    const one = homeRows({ account: account([box()]), lastOpened: 'dev_home', now });
    expect(one[0]?.openedLast).toBe(false);
  });
  it('an older organization’s Whombat opens here, once even when it is linked too, never retired', () => {
    const old = {
      device: 'dev_old',
      orgId: 'org_1',
      name: 'Workshop',
      state: 'claimed' as const,
      contentPeerId: 'peer',
      lastSeenAt: s - 30,
      revocationsPending: 0,
    };
    const rows = homeRows({
      account: account([box()]),
      hosted: [old, { ...old, device: 'dev_home' }, { ...old, device: 'dev_gone', state: 'retired' }],
      lastOpened: null,
      now,
    });
    expect(rows.map((r) => r.device)).toEqual(['dev_home', 'dev_old']);
    expect(rows[1]).toMatchObject({ open: { kind: 'here' }, text: 'Online', tone: 'ok' });
  });
  it('one linked at its own address says how it is doing, lets no new device in, and opens where it is let in', () => {
    const barn: ApplianceSummary = {
      device: 'dev_barn',
      orgId: 'org_1',
      name: 'Barn',
      state: 'claimed',
      contentPeerId: 'peer',
      lastSeenAt: s - 30,
      revocationsPending: 0,
      ownAddress: true,
    };
    const [row] = homeRows({ account: null, hosted: [barn], lastOpened: null, now });
    expect(row).toMatchObject({ text: 'Online', tone: 'ok', open: null, letIn: false, host: null });
    expect(homeRowActions(row as NonNullable<typeof row>, { owner: null, opensHere: true }).open).toBe(false);
    const known = { device: 'dev_barn', enrolled: true } as KnownAppliance;
    const [inHere] = homeRows({ account: null, hosted: [barn], known: [known], lastOpened: null, now });
    expect(homeRowActions(inHere as NonNullable<typeof inHere>, { owner: true, opensHere: true }).open).toBe(
      true,
    );
  });
  it('this device’s Whombats: matched by id or address, a joined one listed once, a retired one last', () => {
    const rec = (patch: Partial<KnownAppliance>): KnownAppliance => ({
      device: 'dev_x',
      orgId: 'org_1',
      name: null,
      peerId: 'peer',
      pinSource: 'claim',
      enrolled: true,
      kitPending: false,
      ...patch,
    });
    const org = (patch: Partial<ApplianceSummary>): ApplianceSummary => ({
      device: 'dev_old',
      orgId: 'org_1',
      name: 'Workshop',
      state: 'claimed',
      contentPeerId: 'peer',
      lastSeenAt: s - 30,
      revocationsPending: 0,
      ...patch,
    });
    const rows = homeRows({
      account: account([box()]),
      hosted: [
        org({ revocationsPending: 1 }),
        org({ device: 'dev_new' }),
        org({ device: 'dev_gone', state: 'retired', name: 'Lab' }),
        org({ device: 'dev_forgotten', state: 'retired' }),
      ],
      known: [
        // Let in to the Link box by its address, under its peer id, and named there since.
        rec({
          device: 'peer_home',
          name: 'Home office',
          ownAddress: 'https://maple-otter-river.box.whombat.app/',
        }),
        rec({ device: 'dev_old' }),
        rec({ device: 'dev_gone' }),
        rec({ device: 'dev_joined', name: 'Neighbour', ownAddress: 'https://cedar.whombat.app/' }),
        rec({ device: 'dev_pinned', enrolled: false }),
      ],
      lastOpened: null,
      now,
    });
    expect(rows.map((r) => r.device)).toEqual(['dev_home', 'dev_old', 'dev_new', 'dev_joined', 'dev_gone']);
    expect(rows[0]).toMatchObject({
      name: 'Home office',
      known: { device: 'peer_home' },
      open: { kind: 'app' },
      locked: false,
      letIn: false,
    });
    expect(rows[1]).toMatchObject({ tone: 'warn', letIn: false });
    expect(rows[1]?.text).toContain('1 removed device');
    expect(rows[2]).toMatchObject({ letIn: true, known: null });
    expect(rows[3]).toMatchObject({ name: 'Neighbour', open: { kind: 'app' }, host: 'cedar.whombat.app' });
    expect(rows[4]).toMatchObject({ retired: true, open: null, name: 'Lab' });
  });
  it('a row offers what this device and the person may do there', () => {
    const k = { enrolled: true } as KnownAppliance;
    const link = box();
    const appliance = { device: 'dev_old' } as ApplianceSummary;
    const row = { open: null, known: null, link: null, appliance: null, retired: false, letIn: false };
    const own = { owner: true, opensHere: true };
    // A Link box let in here, owned: everything.
    expect(homeRowActions({ ...row, known: k, link }, own)).toEqual({
      open: true,
      letIn: false,
      settings: true,
      rename: true,
      look: true,
      forget: true,
      remove: true,
    });
    // A member there: no rename, no purpose; one not let in here opens at its address only.
    expect(homeRowActions({ ...row, known: k, link }, { owner: false, opensHere: true })).toMatchObject({
      rename: false,
      look: false,
      settings: true,
    });
    expect(
      homeRowActions({ ...row, link, open: { kind: 'unlock', host: 'x.example.com' } }, own),
    ).toMatchObject({ open: true, settings: false, rename: false, forget: false, remove: true });
    // An older organization's Whombat not let in here: let in, and its directory name can change.
    expect(homeRowActions({ ...row, appliance, open: { kind: 'here' }, letIn: true }, own)).toMatchObject({
      open: false,
      letIn: true,
      rename: true,
    });
    // Retired: only forgotten.
    expect(homeRowActions({ ...row, appliance, known: k, retired: true }, own)).toEqual({
      open: false,
      letIn: false,
      settings: false,
      rename: false,
      look: false,
      forget: true,
      remove: false,
    });
  });
  it('a Whombat Home box isn’t one of the Whombats: Your homes lists it', () => {
    const homeBox = box({ device: 'wb-home', name: null, kind: 'homebox', host: 'linden.whombat.app' });
    const rows = homeRows({
      account: account([homeBox, box()]),
      // A record this device keeps for a Whombat at the same address isn't about the Home box.
      known: [
        { enrolled: true, device: 'peer_x', ownAddress: 'https://linden.whombat.app/' } as KnownAppliance,
      ],
      lastOpened: null,
      now,
    });
    expect(rows.map((r) => [r.device, r.kind])).toEqual([
      ['dev_home', 'whombat'],
      ['peer_x', 'whombat'],
    ]);
  });
  it('“Online” only while this device’s connection is open', () => {
    const row = { tone: 'mut' as const, text: 'Not heard from since 4 hours ago' };
    expect(homeRowLine(row, true)).toEqual({ tone: 'ok', text: 'Online' });
    expect(homeRowLine(row, false)).toEqual(row);
  });
  it('the plan in one line, counting the boxes by kind; nothing before the first', () => {
    expect(homePlanLine(account([box(), box({ device: 'b' })]))?.text).toBe(
      'Whombat Link · Free for good · 2 Whombats',
    );
    const home = box({ device: 'h', kind: 'homebox' });
    expect(homePlanLine(account([box(), box({ device: 'b' }), home]))?.text).toBe(
      'Whombat Link · Free for good · 2 Whombats and 1 home',
    );
    expect(homePlanLine(account([home, { ...home, device: 'h2' }]))?.text).toBe(
      'Whombat Link · Free for good · 2 homes',
    );
    expect(homePlanLine(account([home]))?.text).toBe('Whombat Link · Free for good');
    expect(homePlanLine(account([box(), home]), undefined, 'nl')?.text).toContain('1 Whombat en 1 huis');
    // Boxes this app left out still count in the plan, so it says how many there are in all.
    expect(homePlanLine({ ...account([box(), home]), leftOut: 1 })?.text).toBe(
      'Whombat Link · Free for good · 3 boxes',
    );
    expect(homePlanLine({ ...account([]), leftOut: 1 })?.text).toBe('Whombat Link · Free for good');
    const none = account([]);
    none.plan = { ...none.plan, state: 'none', discount: null };
    expect(homePlanLine(none)).toBeNull();
  });
});

describe('the menu under a box’s name', () => {
  it('there while the box has Link', () => {
    expect(boxHasAccount('on')).toBe(true);
    expect(boxHasAccount('ended')).toBe(true);
    expect(boxHasAccount('off')).toBe(false);
    expect(boxHasAccount(null)).toBe(false);
  });
  it('the other Whombats by name, each opening at its own address while that works', () => {
    const rows = boxMenuRows(
      [
        {
          device: 'b',
          name: 'Studio',
          state: 'on',
          host: 'cedar-lark-meadow.box.whombat.app',
          lastSeenAt: null,
        },
        { device: 'c', name: 'Cabin', state: 'starting', host: null, lastSeenAt: null },
      ],
      now,
    );
    expect(rows.map((r) => r.name)).toEqual(['Cabin', 'Studio']);
    expect(rows[0]).toMatchObject({ url: null, text: whombatLinkText('en').boxStarting, tone: 'warn' });
    // A Whombat that is fine says so the way every row does, never by its address.
    expect(rows[1]).toMatchObject({ url: 'https://cedar-lark-meadow.box.whombat.app/#passkey', text: null });
  });
});
