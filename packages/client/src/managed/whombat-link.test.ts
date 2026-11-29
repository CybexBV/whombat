import { LINK_OFFER_TEXT, LINK_PRICE_TEXT, LINK_PRICE_YEAR_TEXT } from '@whombat/protocol';
import { TAILSCALE_OFF } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';
import { ACCOUNT_SITE_URL } from './home';
import type { KnownAppliance } from './registry';
import {
  addressRowView,
  BOX_APP_STEPS,
  boxClaimSteps,
  boxSetupAiKicker,
  boxSetupSteps,
  channelErrorText,
  channelView,
  defaultWhombatName,
  knownBoxRows,
  knownSummaries,
  LINK_JOURNEY_STEPS,
  LINK_KEEP_URL,
  type LinkSummary,
  linkBannerView,
  linkPageText,
  linkPollMs,
  linkRowView,
  readReach,
  tailscalePageName,
  tailscaleRowView,
  timeLeft,
  whombatLinkErrorText,
  channelText,
  knownBoxesText,
  reachChoiceText,
  reachText,
} from './whombat-link';

const NOW = Date.parse('2026-11-18T12:00:00Z');
const SINCE = '2026-11-18T11:00:00Z';
const TS_ON = { ...TAILSCALE_OFF, state: 'on' as const, name: 'home.tail1234.ts.net', https: true };

const link = (over: Partial<LinkSummary>): LinkSummary => ({ state: 'off', since: SINCE, ...over });

function sessionAnswering(status: number, body: unknown): ApplianceSession {
  return { invoke: async () => ({ status, body }) } as unknown as ApplianceSession;
}

describe('readReach', () => {
  it('reads null from a box before Link', async () => {
    const s = sessionAnswering(404, { error: { code: 'unknown_op', message: 'No operation reach.get' } });
    await expect(readReach(s)).resolves.toBeNull();
  });
  it('throws anything else', async () => {
    const s = sessionAnswering(500, { error: { code: 'failed', message: 'x' } });
    await expect(readReach(s)).rejects.toBeInstanceOf(OperationError);
  });
  it('reads the answer', async () => {
    const s = sessionAnswering(200, { link: link({ state: 'on' }), ownAddress: null, tailscale: null });
    await expect(readReach(s)).resolves.toMatchObject({ link: { state: 'on' } });
  });
});

describe('linkRowView', () => {
  it('offers turning Link on when off, but not on the iPhone', () => {
    const off = linkRowView(link({}), { offerLink: true, now: NOW });
    expect(off).toMatchObject({ tone: 'mut', title: reachText('en').link.off, action: 'on', more: true });
    expect(off.meta).toBe(LINK_OFFER_TEXT);
    const ios = linkRowView(link({}), { offerLink: false, now: NOW });
    expect(ios.action).toBeNull();
    expect(ios.meta).not.toMatch(/app\.whombat\.com|€/);
    // What Link gives is no price: the iPhone says it too.
    expect(ios.more).toBe(true);
    expect(linkRowView(link({ state: 'on' }), { offerLink: true, now: NOW }).more).toBe(false);
  });

  it('shows the code and where to type it while Link starts', () => {
    const v = linkRowView(
      link({
        state: 'starting',
        pending: {
          code: 'ABCD-EFGH',
          url: 'https://app.whombat.com/link',
          expiresAt: '2026-11-18T12:10:00Z',
        },
      }),
      { offerLink: true, now: NOW },
    );
    expect(v.code).toMatchObject({
      code: 'ABCD-EFGH',
      where: 'app.whombat.com/link',
      url: 'https://app.whombat.com/link?code=ABCD-EFGH',
      left: '10:00',
    });
    expect(v.meta).toContain('Open app.whombat.com/link and enter ABCD-EFGH.');
    expect(v.action).toBe('cancel');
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

  it('never shows the code on the iPhone', () => {
    const v = linkRowView(
      link({
        state: 'starting',
        pending: {
          code: 'ABCD-EFGH',
          url: 'https://app.whombat.com/link',
          expiresAt: '2026-11-18T12:10:00Z',
        },
      }),
      { offerLink: false, now: NOW },
    );
    expect(v.code).toBeNull();
    expect(v.meta).not.toContain('app.whombat.com');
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
    expect(LINK_KEEP_URL).toBe(`${ACCOUNT_SITE_URL}/account`);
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
  });
  it('drops the offer once Tailscale is on, or where there is none', () => {
    expect(linkBannerView({ link: link({ state: 'ended' }), tailscale: TS_ON })?.tailscale).toBe(false);
    expect(linkBannerView({ link: link({ state: 'ended' }), tailscale: null })?.tailscale).toBe(false);
  });
});

describe('words and small parts', () => {
  it('says Easy and Expert as the installer does, the price from the one offer sentence', () => {
    const { easy, expert } = reachChoiceText('en');
    expect(easy.label).toBe(`${easy.kind} · ${easy.name}`);
    expect(expert.label).toBe(`${expert.kind} · ${expert.name}`);
    expect(easy.price).toBe(LINK_OFFER_TEXT);
    expect(easy.price).toContain(LINK_PRICE_TEXT);
    expect(easy.price).toContain(LINK_PRICE_YEAR_TEXT);
    expect(easy.points).toHaveLength(6);
    expect(expert.points).toHaveLength(2);
    expect([...easy.points, ...expert.points, expert.line].join(' ')).not.toMatch(/€/);
    // The setup's one-time card is Easy's.
    expect(reachText('en').offer).toMatchObject({ title: easy.label, tag: easy.tag, price: LINK_OFFER_TEXT });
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
    expect(channelView({ channel: 'development' }).channel).toBe('development');
  });
  it('calls the development channel Beta; the wire name stays', () => {
    expect(channelText('en').development).toBe('Beta');
    expect(channelText('en').switched('development')).toContain('Beta');
    expect(channelText('en').switched('production')).toContain('Production');
    expect(
      Object.values(channelText('en'))
        .filter((w) => typeof w === 'string')
        .join(' '),
    ).not.toContain('Development');
  });
});

describe('the setup', () => {
  it('makes the passkey at the address and asks about reach elsewhere; backups, name and agent aren’t steps', () => {
    expect(boxSetupSteps({ atAddress: true })).toEqual(['claim', 'account', 'passkey', 'ai']);
    expect(boxSetupSteps({ atAddress: false })).toEqual(['claim', 'account', 'reach', 'ai']);
  });
  it('from the link page: Link your Whombat counts first, and Who are you? isn’t asked', () => {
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
  it('lists this device’s boxes, the open one first, with where each opens', () => {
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
    expect(rows[2]).toMatchObject({ web: 'https://zoo1.box.whombat.app/', meta: 'zoo1.box.whombat.app' });
  });
});

describe('addressRowView', () => {
  it('says the address is coming while Link runs, and that it comes with Link otherwise', () => {
    const base = { ownAddress: null, tailscale: null };
    expect(addressRowView({ ...base, link: link({ state: 'on' }) })?.title).toBe(
      reachText('en').address.coming,
    );
    expect(addressRowView({ ...base, link: link({ state: 'off' }) })?.title).toBe(
      reachText('en').address.none,
    );
    expect(addressRowView({ ...base, link: null })).toBeNull();
  });

  it('leaves out “it comes with Link” where Link isn’t offered (the iPhone)', () => {
    const base = { ownAddress: null, tailscale: null };
    const plain = { offerLink: false };
    expect(addressRowView({ ...base, link: link({ state: 'off' }) }, plain)).toBeNull();
    expect(addressRowView({ ...base, link: link({ state: 'ended' }) }, plain)).toBeNull();
    expect(addressRowView({ ...base, link: link({ state: 'starting' }) }, plain)?.title).toBe(
      reachText('en').address.coming,
    );
  });
});

describe('the switcher from this device’s boxes (LNK-43)', () => {
  it('lists the boxes it is let in to, each saying where it opens', async () => {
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
      ['Cabin', 'maple-otter-river.box.whombat.app'],
    ]);
  });
});
