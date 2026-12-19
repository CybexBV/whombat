import { LINK_OFFER_DEFAULT } from '@whombat/control-contracts';
import { LINK_PRICE_TEXT } from '@whombat/protocol';
import { type OwnAddressSummary, TAILSCALE_OFF } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../session/managed-ops';
import { type ApplianceSession, OutcomeUnknownError } from '../session/types';
import { linkOfferSentence } from './link-offer';
import type { KnownAppliance } from './registry';
import {
  BOX_APP_STEPS,
  boxClaimSteps,
  boxSetupAiKicker,
  boxSetupSteps,
  channelErrorText,
  channelText,
  channelView,
  defaultWhombatName,
  knownBoxesText,
  knownBoxRows,
  knownSummaries,
  LINK_JOURNEY_STEPS,
  LINK_KEEP_URL,
  type LinkSummary,
  linkBannerView,
  linkPageText,
  linkPollMs,
  linkRowView,
  oldAddressRowView,
  openRowView,
  reachChoiceText,
  reachText,
  readReach,
  setOldAddressClosed,
  setOpenFromAnywhere,
  tailscalePageName,
  tailscaleRowView,
  timeLeft,
  whombatLinkErrorText,
} from './whombat-link';

const NOW = Date.parse('2026-11-18T12:00:00Z');
const SINCE = '2026-11-18T11:00:00Z';
const TS_ON = { ...TAILSCALE_OFF, state: 'on' as const, name: 'home.tail1234.ts.net', https: true };

const link = (over: Partial<LinkSummary>): LinkSummary => ({ state: 'off', since: SINCE, ...over });

function sessionAnswering(status: number, body: unknown): ApplianceSession {
  return { invoke: async () => ({ status, body }) } as unknown as ApplianceSession;
}

describe('readReach', () => {
  it('reads the answer, null from a box before Link, and throws anything else', async () => {
    const before = sessionAnswering(404, {
      error: { code: 'unknown_op', message: 'No operation reach.get' },
    });
    await expect(readReach(before)).resolves.toBeNull();
    const failed = sessionAnswering(500, { error: { code: 'failed', message: 'x' } });
    await expect(readReach(failed)).rejects.toBeInstanceOf(OperationError);
    const s = sessionAnswering(200, { link: link({ state: 'on' }), ownAddress: null, tailscale: null });
    await expect(readReach(s)).resolves.toMatchObject({ link: { state: 'on' } });
  });
});

describe('setOpenFromAnywhere', () => {
  const own = (reachable: boolean): OwnAddressSummary => ({
    host: 'maple.whombat.app',
    url: 'https://maple.whombat.app/',
    state: 'ready',
    reachable,
    certificateEndsAt: null,
    watch: { lastCheckAt: null, missed: [], foreign: [] },
  });
  /** A session that answers each op as `answers` says; one that throws loses its answer. */
  function sessionOf(answers: Record<string, () => { status: number; body: unknown }>): ApplianceSession {
    return { invoke: async (op: string) => answers[op]?.() } as unknown as ApplianceSession;
  }
  const nowOff = () => ({
    status: 200,
    body: { link: link({ state: 'on' }), ownAddress: own(false), tailscale: null },
  });

  it('gives what the box answered, and nothing on its refusal', async () => {
    const answered = sessionOf({
      'ownAddress.reach.set': () => ({ status: 200, body: { ownAddress: own(false) } }),
    });
    await expect(setOpenFromAnywhere(answered, false)).resolves.toMatchObject({ reachable: false });
    // A refusal is the box's answer: not read again, even when the state happens to look like the change.
    const refused = sessionOf({
      'ownAddress.reach.set': () => ({ status: 403, body: { error: { code: 'forbidden', message: 'x' } } }),
      'reach.get': nowOff,
    });
    await expect(setOpenFromAnywhere(refused, false)).resolves.toBeNull();
  });

  it('reads the state again when the answer was lost with the route it came by', async () => {
    const lost = sessionOf({
      'ownAddress.reach.set': () => {
        throw new OutcomeUnknownError('ownAddress.reach.set', 'req_1');
      },
      'reach.get': nowOff,
    });
    await expect(setOpenFromAnywhere(lost, false)).resolves.toMatchObject({ reachable: false });
    await expect(setOpenFromAnywhere(lost, true)).resolves.toBeNull();
    const gone = sessionOf({
      'ownAddress.reach.set': () => {
        throw new OutcomeUnknownError('ownAddress.reach.set', 'req_2');
      },
    });
    await expect(setOpenFromAnywhere(gone, false)).resolves.toBeNull();
  });
});

describe('setOldAddressClosed', () => {
  const own = (closed: boolean): OwnAddressSummary => ({
    host: 'maple.whombat.app',
    url: 'https://maple.whombat.app/',
    state: 'ready',
    reachable: true,
    certificateEndsAt: null,
    watch: { lastCheckAt: null, missed: [], foreign: [] },
    closed,
    onlyHere: 0,
  });
  function sessionOf(answers: Record<string, () => { status: number; body: unknown }>): ApplianceSession {
    return { invoke: async (op: string) => answers[op]?.() } as unknown as ApplianceSession;
  }
  const nowClosed = () => ({
    status: 200,
    body: { link: link({ state: 'on' }), ownAddress: own(true), tailscale: null },
  });

  it('gives what the box answered, nothing on its refusal, and reads again when the answer was lost', async () => {
    const answered = sessionOf({
      'ownAddress.closed.set': () => ({ status: 200, body: { ownAddress: own(true) } }),
    });
    await expect(setOldAddressClosed(answered, true)).resolves.toMatchObject({ closed: true });
    const refused = sessionOf({
      'ownAddress.closed.set': () => ({ status: 403, body: { error: { code: 'forbidden', message: 'x' } } }),
      'reach.get': nowClosed,
    });
    await expect(setOldAddressClosed(refused, true)).resolves.toBeNull();
    // This device may have come in by the address it just closed: what the box says once it is back decides.
    const lost = sessionOf({
      'ownAddress.closed.set': () => {
        throw new OutcomeUnknownError('ownAddress.closed.set', 'req_1');
      },
      'reach.get': nowClosed,
    });
    await expect(setOldAddressClosed(lost, true)).resolves.toMatchObject({ closed: true });
    await expect(setOldAddressClosed(lost, false)).resolves.toBeNull();
  });
});

describe('linkRowView', () => {
  it('offers turning Link on when off, but not on the iPhone', () => {
    const off = linkRowView(link({}), { offerLink: true, now: NOW });
    expect(off).toMatchObject({ tone: 'mut', title: reachText('en').link.off, action: 'on', more: true });
    expect(off.meta).toBe(linkOfferSentence(null, 'en'));
    // Control's offer, when the box has one, is the price said.
    const offer = { ...LINK_OFFER_DEFAULT, monthCents: 500 };
    expect(linkRowView(link({ offer }), { offerLink: true, now: NOW }).meta).toContain('€5 a month');
    const ios = linkRowView(link({}), { offerLink: false, now: NOW });
    expect(ios.action).toBeNull();
    expect(ios.meta).not.toMatch(/app\.whombat\.com|€/);
    // What Link gives is no price: the iPhone says it too.
    expect(ios.more).toBe(true);
    expect(linkRowView(link({ state: 'on' }), { offerLink: true, now: NOW }).more).toBe(false);
    // With Open from anywhere off, the on-row doesn't promise reach from anywhere.
    const open = linkRowView(link({ state: 'on' }), { offerLink: false, now: NOW, locale: 'en' }).meta;
    const closed = linkRowView(link({ state: 'on' }), {
      offerLink: false,
      now: NOW,
      locale: 'en',
      openFromAnywhere: false,
    }).meta;
    expect(closed).not.toBe(open);
    expect(closed).not.toMatch(/anywhere/i);
  });

  it('shows the code and where to type it while Link starts, never on the iPhone', () => {
    const starting = link({
      state: 'starting',
      pending: {
        code: 'ABCD-EFGH',
        url: 'https://app.whombat.com/link',
        expiresAt: '2026-11-18T12:10:00Z',
      },
    });
    const v = linkRowView(starting, { offerLink: true, now: NOW });
    expect(v.code).toMatchObject({
      code: 'ABCD-EFGH',
      where: 'app.whombat.com/link',
      url: 'https://app.whombat.com/link?code=ABCD-EFGH',
      left: '10:00',
    });
    expect(v.meta).toContain('ABCD-EFGH');
    expect(v.action).toBe('cancel');
    const ios = linkRowView(starting, { offerLink: false, now: NOW });
    expect(ios.code).toBeNull();
    expect(ios.meta).not.toContain('app.whombat.com');
  });

  it('asks for a new code once it ran out', () => {
    const v = linkRowView(
      link({
        state: 'starting',
        pending: {
          code: 'ABCD-EFGH',
          url: 'https://app.whombat.com/link',
          expiresAt: '2026-11-18T11:59:00Z',
        },
      }),
      { offerLink: true, now: NOW },
    );
    expect(v.action).toBe('newCode');
    expect(v.code?.left).toBeNull();
  });

  it('says it waits for an address when the day ran out', () => {
    const v = linkRowView(link({ state: 'starting', waitingForAddress: true }), {
      offerLink: true,
      now: NOW,
    });
    expect(v.title).toBe(reachText('en').link.waitingAddress);
    expect(v.action).toBeNull();
  });

  it('says the free month while it runs', () => {
    const v = linkRowView(
      link({ state: 'on', trialEndsAt: '2026-12-18T12:00:00Z', email: 'mara@example.com' }),
      {
        offerLink: true,
        now: NOW,
      },
    );
    expect(v).toMatchObject({ tone: 'ok', action: 'off', keep: LINK_KEEP_URL });
    expect(v.meta).toContain('18 Dec');
    expect(v.meta).toContain('mara@example.com');
  });

  it('offers keeping Link while the free month runs and while it ends, never on the iPhone', () => {
    const trial = link({ state: 'on', trialEndsAt: '2026-12-18T12:00:00Z' });
    const grace = link({ state: 'grace', graceEndsAt: '2026-11-25T12:00:00Z' });
    expect(linkRowView(grace, { offerLink: true, now: NOW }).keep).toBe(LINK_KEEP_URL);
    expect(linkRowView(trial, { offerLink: false, now: NOW }).keep).toBeNull();
    expect(linkRowView(grace, { offerLink: false, now: NOW }).keep).toBeNull();
    // With Keep the main button, the row's words leave Tailscale to Tailscale's row; the iPhone still says to turn it on.
    expect(linkRowView(grace, { offerLink: true, now: NOW }).meta).not.toContain('Turn on Tailscale');
    expect(linkRowView(grace, { offerLink: false, now: NOW }).meta).toContain('Turn on Tailscale');
    // Paid for, or the free month over: nothing to keep.
    expect(linkRowView(link({ state: 'on' }), { offerLink: true, now: NOW }).keep).toBeNull();
    const over = link({ state: 'on', trialEndsAt: '2026-11-17T12:00:00Z' });
    expect(linkRowView(over, { offerLink: true, now: NOW }).keep).toBeNull();
    expect(linkRowView(link({ state: 'ended' }), { offerLink: true, now: NOW }).keep).toBeNull();
  });

  it('says when Link ends and what still works', () => {
    const grace = linkRowView(link({ state: 'grace', graceEndsAt: '2026-11-25T12:00:00Z' }), {
      offerLink: true,
      now: NOW,
    });
    expect(grace.title).toContain('25 Nov');
    expect(grace.tone).toBe('warn');
    const ended = linkRowView(link({ state: 'ended' }), { offerLink: false, now: NOW });
    expect(ended).toMatchObject({ tone: 'bad', title: reachText('en').link.ended, action: null });
    expect(ended.meta).toContain('Tailscale');
    expect(ended.meta).not.toContain('app.whombat.com');
  });
});

describe('openRowView', () => {
  const own = (reachable: boolean): OwnAddressSummary => ({
    host: 'maple.whombat.app',
    url: 'https://maple.whombat.app/',
    state: 'ready',
    reachable,
    certificateEndsAt: null,
    watch: { lastCheckAt: null, missed: [], foreign: [] },
  });
  it('says what the switch gives while Link runs and the box has its own address', () => {
    const on = openRowView({ link: link({ state: 'on' }), ownAddress: own(true) });
    expect(on).toMatchObject({ on: true, tone: 'ok', meta: reachText('en').open.on });
    const off = openRowView({ link: link({ state: 'grace' }), ownAddress: own(false) }, 'nl');
    expect(off).toMatchObject({ on: false, tone: 'mut', title: reachText('nl').open.title });
    expect(off?.meta).toBe(reachText('nl').open.off);
  });
  it('is not there without its own address, or while Link is off or ended', () => {
    expect(openRowView({ link: link({ state: 'on' }), ownAddress: null })).toBeNull();
    expect(openRowView({ link: link({ state: 'off' }), ownAddress: own(true) })).toBeNull();
    expect(openRowView({ link: link({ state: 'ended' }), ownAddress: own(true) })).toBeNull();
    expect(openRowView({ link: null, ownAddress: own(true) })).toBeNull();
    expect(openRowView(null)).toBeNull();
  });
});

describe('oldAddressRowView', () => {
  const HOST = 'maple.whombat.app';
  const own = (over: Partial<OwnAddressSummary>): OwnAddressSummary => ({
    host: HOST,
    url: `https://${HOST}/`,
    state: 'ready',
    reachable: true,
    certificateEndsAt: null,
    watch: { lastCheckAt: null, missed: [], foreign: [] },
    ...over,
  });
  const on = link({ state: 'on' });

  it('names the host, on while the address answers and off once it is closed', () => {
    const open = oldAddressRowView({ link: on, ownAddress: own({ closed: false, onlyHere: 0 }) });
    expect(open).toMatchObject({ open: true, tone: 'ok', title: reachText('en').old.title });
    expect(open?.meta).toBe(reachText('en').old.on(HOST));
    expect(open?.confirm.title).toContain(HOST);
    const closed = oldAddressRowView(
      { link: link({ state: 'grace' }), ownAddress: own({ closed: true, onlyHere: 0 }) },
      'nl',
    );
    expect(closed).toMatchObject({ open: false, tone: 'mut', title: reachText('nl').old.title });
    expect(closed?.meta).toBe(reachText('nl').old.off(HOST));
    // Open from anywhere off leaves the address its own switch.
    const away = oldAddressRowView({ link: on, ownAddress: own({ reachable: false, closed: false }) });
    expect(away?.open).toBe(true);
  });

  it('says how many it would shut out, in the plural each language needs', () => {
    const none = oldAddressRowView({ link: on, ownAddress: own({ closed: false, onlyHere: 0 }) });
    expect(none?.confirm.shutOut).toBeNull();
    for (const locale of ['en', 'nl']) {
      const t = reachText(locale).old;
      const one = oldAddressRowView({ link: on, ownAddress: own({ closed: false, onlyHere: 1 }) }, locale);
      const three = oldAddressRowView({ link: on, ownAddress: own({ closed: false, onlyHere: 3 }) }, locale);
      expect(one?.confirm.shutOut).toBe(t.onlyHere(1));
      expect(three?.confirm.shutOut).toBe(t.onlyHere(3));
      expect(three?.confirm.shutOut).toContain('3');
      expect(t.onlyHere(1)).not.toContain('{count}');
      // One person and three people read differently, not one sentence with the number swapped.
      expect(t.onlyHere(1).replace('1', '3')).not.toBe(t.onlyHere(3));
    }
  });

  it('is there only from a box with the switch, while Link runs and the box has its own address', () => {
    expect(oldAddressRowView({ link: on, ownAddress: own({}) })).toBeNull();
    expect(oldAddressRowView({ link: on, ownAddress: null })).toBeNull();
    expect(
      oldAddressRowView({ link: link({ state: 'off' }), ownAddress: own({ closed: false }) }),
    ).toBeNull();
    expect(
      oldAddressRowView({ link: link({ state: 'ended' }), ownAddress: own({ closed: true }) }),
    ).toBeNull();
    expect(oldAddressRowView({ link: null, ownAddress: own({ closed: false }) })).toBeNull();
    expect(oldAddressRowView(null)).toBeNull();
  });
});

describe('linkBannerView', () => {
  it('shows nothing while Link is on or off', () => {
    expect(linkBannerView({ link: link({ state: 'on' }), tailscale: TAILSCALE_OFF })).toBeNull();
    expect(linkBannerView({ link: null, tailscale: TAILSCALE_OFF })).toBeNull();
    expect(linkBannerView(null)).toBeNull();
  });
  it('offers Tailscale in grace and after', () => {
    const ending = {
      link: link({ state: 'grace', graceEndsAt: '2026-11-25T12:00:00Z' }),
      tailscale: TAILSCALE_OFF,
    };
    const grace = linkBannerView(ending, 'en', { keep: true });
    expect(grace).toMatchObject({ tone: 'warn', tailscale: true, keep: LINK_KEEP_URL });
    expect(grace?.text).toContain('25 Nov');
    expect(grace?.text).toMatch(/^Whombat Link ends on .+\. Keep it,/);
    // A line without the button (the phones') neither offers keeping nor says it.
    const phone = linkBannerView(ending);
    expect(phone).toMatchObject({ tailscale: true, keep: null });
    expect(phone?.text).not.toContain('Keep it');
    expect(linkBannerView({ link: link({ state: 'ended' }), tailscale: TAILSCALE_OFF })).toMatchObject({
      tone: 'bad',
      tailscale: true,
      keep: null,
    });
    // Once Tailscale is on, or where there is none, the offer goes.
    expect(linkBannerView({ link: link({ state: 'ended' }), tailscale: TS_ON })?.tailscale).toBe(false);
    expect(linkBannerView({ link: link({ state: 'ended' }), tailscale: null })?.tailscale).toBe(false);
  });
});

describe('words and small parts', () => {
  it('says Easy and Expert as the installer does, the price from the one offer sentence', () => {
    const { easy, expert } = reachChoiceText('en');
    expect(easy.price).toBe(linkOfferSentence(null, 'en'));
    expect(easy.price).toContain(LINK_PRICE_TEXT);
    expect([...easy.points, ...expert.points, expert.line].join(' ')).not.toMatch(/€/);
    // The setup's one-time card is Easy's.
    expect(reachText('en').offer).toMatchObject({ title: easy.label, tag: easy.tag, price: easy.price });
  });
  it('reads link errors', () => {
    const e = (code: string) => new OperationError('link.on', 409, 'conflict', 'x', { code });
    expect(whombatLinkErrorText(e('whombat_link_busy'))).toBe(reachText('en').link.errors.busy);
    expect(whombatLinkErrorText(e('control_unreachable'))).toBe(reachText('en').link.errors.unreachable);
    expect(whombatLinkErrorText(new Error('x'))).toBe(reachText('en').link.errors.failed);
    expect(channelErrorText(e('update_channel_unavailable'))).toMatch(/can’t choose/);
  });
  it('polls only while Link starts', () => {
    expect(linkPollMs(link({ state: 'starting' }))).toBe(3_000);
    expect(linkPollMs(link({ state: 'starting', waitingForAddress: true }))).toBe(60_000);
    expect(linkPollMs(link({ state: 'on' }))).toBeNull();
  });
  it('reads Tailscale, the link page and the time left', () => {
    expect(tailscaleRowView(TS_ON)).toMatchObject({ on: true, tone: 'ok' });
    expect(tailscaleRowView(TAILSCALE_OFF)).toMatchObject({ on: false, tone: 'mut' });
    expect(tailscaleRowView(null)).toBeNull();
    expect(linkPageText('https://app.whombat.com/link')).toBe('app.whombat.com/link');
    expect(timeLeft('2026-11-18T12:00:05Z', NOW)).toBe('0:05');
    expect(timeLeft('2026-11-18T11:00:00Z', NOW)).toBeNull();
  });
  it('says when a switch to Production waits', () => {
    expect(channelView({ channel: 'production', staysOn: 'whombat-20261118.2' }).meta).toContain(
      'whombat-20261118.2',
    );
    // The development channel is called Beta; the wire name stays.
    expect(channelView({ channel: 'development' }).channel).toBe('development');
    expect(channelText('en').development).toBe('Beta');
    expect(channelText('en').switched('development')).toContain('Beta');
  });
});

describe('the setup', () => {
  it('makes the passkey at the address and asks about reach elsewhere; backups, name and agent aren’t steps', () => {
    expect(boxSetupSteps({ atAddress: true })).toEqual(['claim', 'account', 'passkey', 'ai']);
    expect(boxSetupSteps({ atAddress: false })).toEqual(['claim', 'account', 'reach', 'ai']);
    // From the link page: Link your Whombat counts first, and Who are you? isn’t asked.
    expect(boxSetupSteps({ atAddress: true, fromLink: true, knowsAccount: true })).toEqual([
      'link',
      'claim',
      'passkey',
      'ai',
    ]);
    expect(LINK_JOURNEY_STEPS).toEqual(
      boxSetupSteps({ atAddress: true, fromLink: true, knowsAccount: true }),
    );
  });
  it('counts four whichever way the page was opened, Set up your AI last', () => {
    // From the link page, which sends the email along; or any other way in, which asks for it.
    for (const atAddress of [true, false])
      for (const fromLink of [true, false]) {
        const page = { atAddress, fromLink, knowsAccount: fromLink };
        expect(boxSetupSteps(page)).toEqual([...boxClaimSteps(page), ...BOX_APP_STEPS]);
        expect(boxSetupSteps(page)).toHaveLength(4);
      }
    expect(boxSetupAiKicker()).toBe('STEP 4 OF 4');
  });
  it('names the Whombat after the person, else “My Whombat”', () => {
    expect(defaultWhombatName('Mara Visser')).toBe('Mara’s Whombat');
    expect(defaultWhombatName('  ')).toBe('My Whombat');
    expect(defaultWhombatName(null)).toBe('My Whombat');
  });
  it('knows a Tailscale page', () => {
    expect(tailscalePageName('home.tail1234.ts.net')).toBe('home.tail1234.ts.net');
    expect(tailscalePageName('abcd.box.whombat.app')).toBeNull();
  });
});

describe('knownBoxRows', () => {
  const box = (device: string, over: Partial<KnownAppliance> = {}): KnownAppliance => ({
    device,
    orgId: 'community',
    name: null,
    peerId: device,
    pinSource: 'add-link',
    enrolled: true,
    kitPending: false,
    ...over,
  });
  it('lists this device’s boxes, the open one first, each saying whether it opens here, never its address', () => {
    const rows = knownBoxRows(
      [
        box('b', { name: 'Zoo', ownAddress: 'https://zoo1.box.whombat.app/' }),
        box('a', { name: 'Home' }),
        box('c', { name: 'Cabin', enrolled: false }),
      ],
      'a',
    );
    expect(rows.map((r) => r.device)).toEqual(['a', 'c', 'b']);
    expect(rows[0]?.meta).toBe(knownBoxesText('en').here);
    expect(rows[1]?.meta).toBe(knownBoxesText('en').notIn);
    expect(rows[2]?.meta).toBe(knownBoxesText('en').onDevice);
  });
});

describe('the switcher from this device’s boxes (LNK-43)', () => {
  it('lists the boxes it is let in to, each saying it opens here', async () => {
    const { switcherRows } = await import('./switcher');
    const known: KnownAppliance[] = [
      {
        device: 'a',
        orgId: 'community',
        name: 'Home',
        peerId: 'a',
        pinSource: 'add-link',
        enrolled: true,
        kitPending: false,
      },
      {
        device: 'b',
        orgId: 'community',
        name: 'Cabin',
        peerId: 'b',
        pinSource: 'box',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://maple-otter-river.box.whombat.app/',
      },
      {
        device: 'c',
        orgId: 'community',
        name: 'Old',
        peerId: 'c',
        pinSource: 'box',
        enrolled: false,
        kitPending: false,
      },
    ];
    const list = knownSummaries(known);
    expect(list.map((a) => a.device)).toEqual(['a', 'b']);
    const rows = switcherRows(list, {
      current: 'a',
      known: (d) => known.find((k) => k.device === d),
      local: true,
    });
    expect(rows.map((r) => [r.name, r.meta])).toEqual([
      ['Home', 'This Whombat'],
      ['Cabin', 'On this device'],
    ]);
  });
});
