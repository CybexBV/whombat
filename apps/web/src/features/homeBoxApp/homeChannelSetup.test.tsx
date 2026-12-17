// @vitest-environment jsdom
/**
 * Channels and local devices on the web (Home API 2.25), against a stand-in Home box that answers `devices.channels`
 * and `push.setup` from the contract's made-up home: only the owner on the home network or the box's own Link is
 * asked; a writer choice and a push change are previewed, then confirmed once with the preview's token, which never
 * shows on the page; a lost confirmation goes again with the same request; a change that doesn't fit offers nothing to
 * confirm. The parts read in Dutch as well.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type HomeAppApi, homeChannelsWords, homePushWords } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeBoxHere } from './context';
import { ChannelReview } from './HomeChannelReview';
import type { SetupCtx } from './HomeChannelSetupBits';
import { PushSetup } from './HomePushSetup';

type Version = NonNullable<HomeBoxHere['version']>;
const V25 = { major: 2, minor: 25 } as Version;
const CW = homeChannelsWords('en');
const PW = homePushWords('en');
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
const now = () => new Date(Date.now() - 1000).toISOString();

/* A made-up home, Willow Court: one lamp found twice over Matter, a held routine, a broker and an ESPHome node. */

const REV = 7;
const PUSH_REV = 3;
const READ = '2026-12-17T09:59:40+01:00';
const fresh = { availability: 'available', at: READ } as const;
const REF = {
  tie: 'pt_willowlampaaaaaa',
  rule: 'hr_willowlampaaaaaa',
  broker: 'pc_willowbrokeraaaa',
  node: 'pn_willownodeaaaaaa',
  key: 'pk_willowkeyaaaaaaa',
  keyNext: 'pk_willowkeybbbbbbb',
  plug: 'pd_willowplugaaaaaa',
  motion: 'pd_willowmotionaaaa',
  endpoint: 'pe_willowsensoraaaa',
} as const;
const TOKEN = { writer: '4a1c'.repeat(16), push: '6e2f'.repeat(16) } as const;

const channelSummary = () => ({
  revision: REV,
  checked: now(),
  values: 6,
  writes: 3,
  readOnly: 1,
  inferred: 0,
  secondary: 0,
  unavailable: 0,
  stale: 0,
  ties: { waiting: 1, lapsed: 0, chosen: 0 },
  held: 1,
});
const claimant = (device: string, name: string) =>
  ({ device, name, room: 'study', protocol: 'matter', values: 1, availability: 'available' }) as const;
const tie = {
  tie: REF.tie,
  scope: 'radio',
  state: 'waiting',
  lapsed: false,
  claimants: [claimant('study-lamp', 'Study lamp'), claimant('study-lamp-2', 'Study lamp (found again)')],
  values: 2,
  rules: 1,
  chosen: null,
};
const writerPreview = () => ({
  status: 'preview',
  tie: REF.tie,
  revision: REV,
  choose: { kind: 'confirm', device: 'study-lamp' },
  confirm: TOKEN.writer,
  expires: soon(),
  values: [
    { value: 'study-lamp.on', device: 'study-lamp', gang: null, before: 'tie', after: 'chosen' },
    { value: 'study-lamp-2.on', device: 'study-lamp-2', gang: null, before: 'tie', after: 'not_chosen' },
  ],
  valuesMore: 0,
  rules: [{ rule: REF.rule, name: 'Study lamp at dusk', effect: 'held', values: 1 }],
  rulesMore: 0,
});
const writerSaved = (request: unknown, again = false) => ({
  status: 'saved',
  request,
  again,
  tie: { ...tie, state: 'chosen', chosen: { device: 'study-lamp', by: 'Sam Rivera', at: READ } },
  summary: { ...channelSummary(), revision: REV + 1, ties: { waiting: 0, lapsed: 0, chosen: 1 } },
});

const pushSummary = () => ({
  revision: PUSH_REV,
  checked: now(),
  connections: [
    {
      connection: REF.broker,
      name: 'Garage broker',
      state: 'connected',
      since: READ,
      sessions: 1,
      candidates: 2,
      endpoints: 1,
    },
  ],
  nodes: 1,
  keys: 1,
  capacity: { mqtt: { endpoints: 1, max: 48 }, esphome: { endpoints: 0, max: 48, nodes: 1, nodesMax: 32 } },
  candidates: { ready: 1, unsupported: 0, ambiguous: 1, native_route: 0, unavailable: 0, changed: 0 },
  endpoints: { live: 1, waiting: 0, stopped: 0 },
});
const candidate = (ref: string, name: string, status: 'ready' | 'ambiguous', canWrite: boolean) => ({
  candidate: ref,
  family: 'mqtt',
  connection: REF.broker,
  node: null,
  name,
  type: 'switch',
  unit: null,
  canWrite,
  status,
  unsupported: [],
  unsupportedMore: 0,
  fresh,
  endpoint: null,
  seen: READ,
});
const pushPreview = (change: unknown, fits: boolean) => ({
  status: 'preview',
  revision: PUSH_REV,
  change,
  fits,
  ...(fits ? { confirm: TOKEN.push, expires: soon() } : {}),
  capacity: fits
    ? { mqtt: { endpoints: 2, max: 48 }, esphome: { endpoints: 0, max: 48, nodes: 1, nodesMax: 32 } }
    : { mqtt: { endpoints: 49, max: 48 }, esphome: { endpoints: 0, max: 48, nodes: 1, nodesMax: 32 } },
  nodes: [],
  endpoints: [
    { candidate: REF.plug, endpoint: null, family: 'mqtt', name: 'Garage plug', effect: 'add', write: 'ask' },
  ],
  endpointsMore: 0,
  rules: [],
  rulesMore: 0,
});

type Input = { action: string; request?: string; confirm?: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

/** A stand-in Home box: each call's answers from the contract's examples, kept current. */
function homeBox(over: Partial<Record<string, Answer>> = {}) {
  const sent: (Input & { call: string })[] = [];
  const channels: Record<string, Answer> = {
    summary: () => ({ status: 'summary', summary: channelSummary() }),
    ties: () => ({ status: 'ties', revision: REV, ties: [tie], next: null }),
    approvals: () => ({
      status: 'approvals',
      revision: REV,
      approvals: [
        {
          rule: REF.rule,
          name: 'Study lamp at dusk',
          values: [{ value: 'study-lamp.on', scene: null, why: 'writer_unconfirmed' }],
          valuesMore: 0,
          next: ['choose_writer', 'check_rule'],
        },
      ],
      next: null,
    }),
    channels: () => ({ status: 'channels', revision: REV, rows: [], next: null }),
    'writer.preview': () => writerPreview(),
    'writer.confirm': (input) => writerSaved(input.request),
  };
  const push: Record<string, Answer> = {
    summary: () => ({ status: 'summary', summary: pushSummary() }),
    nodes: () => ({
      status: 'nodes',
      revision: PUSH_REV,
      nodes: [
        {
          node: REF.node,
          name: 'garage-node',
          state: 'connected',
          key: { key: REF.key, name: 'Garage node key', state: 'current' },
          since: READ,
          capacity: { node: REF.node, entities: 0, max: 48 },
          candidates: 0,
        },
      ],
      next: null,
    }),
    keys: () => ({
      status: 'keys',
      revision: PUSH_REV,
      keys: [
        { key: REF.key, name: 'Garage node key', node: REF.node, added: READ },
        { key: REF.keyNext, name: 'Garage node key, new', node: null, added: READ },
      ],
      next: null,
    }),
    candidates: () => ({
      status: 'candidates',
      revision: PUSH_REV,
      candidates: [
        candidate(REF.plug, 'Garage plug', 'ready', true),
        candidate(REF.motion, 'Garage motion', 'ambiguous', false),
      ],
      next: null,
    }),
    endpoints: () => ({ status: 'endpoints', revision: PUSH_REV, endpoints: [], next: null }),
    preview: (input) => pushPreview(input.change, true),
    confirm: (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      summary: { ...pushSummary(), revision: PUSH_REV + 1 },
    }),
  };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, ...input });
      const answer =
        over[`${call} ${input.action}`] ?? (call === 'push.setup' ? push : channels)[input.action];
      if (!answer) throw new Error(`unexpected ${call} ${input.action}`);
      return answer(input);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function hereOf(
  app: HomeAppApi,
  {
    role = 'owner',
    route = 'home_network',
    version = V25,
  }: {
    role?: 'owner' | 'admin' | 'member';
    route?: 'home_network' | 'whombat' | 'own_link';
    version?: Version;
  } = {},
): HomeBoxHere {
  return {
    box: 'box-a',
    base: '/homebox/box-a',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
}

const ctxOf = (here: HomeBoxHere, locale = 'en'): SetupCtx => ({
  here,
  o: { locale, timeZone: 'Europe/Amsterdam' },
  cw: homeChannelsWords(locale),
});

function show(ui: ReactNode) {
  const qc = makeHomeBoxQueryClient();
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return render(<RouterProvider router={router} />);
}

async function found<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): Promise<T> {
  return waitFor(() => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

const confirms = <T extends { action: string }>(sent: T[]) =>
  sent.filter((s) => s.action === 'writer.confirm' || s.action === 'confirm');

afterEach(() => cleanup());

describe('who is asked', () => {
  it('never asks an older Home box, an admin, or through a Whombat', async () => {
    const cases = [
      { version: { major: 2, minor: 24 } as Version, why: 'older' },
      { role: 'admin' as const, why: 'role' },
      { route: 'whombat' as const, why: 'route' },
    ];
    for (const { why, ...o } of cases) {
      const { app, sent } = homeBox();
      const { unmount } = show(<ChannelReview ctx={ctxOf(hereOf(app, o))} />);
      await found(`[data-home-setup-access="${why}"]`);
      expect(sent).toEqual([]);
      unmount();
    }
  });

  it('lets the owner choose on the box’s own Link', async () => {
    const { app } = homeBox();
    show(<ChannelReview ctx={ctxOf(hereOf(app, { route: 'own_link' }))} />);
    await found('[data-home-channels-choose="study-lamp"]');
  });
});

describe('the owner’s writer choice', () => {
  it('previews a choice, confirms it once with the preview’s token, and never shows the token', async () => {
    const { app, sent } = homeBox();
    show(<ChannelReview ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await found('[data-home-channels-choose="study-lamp"]'));
    const panel = await found('[data-home-setup-preview="writer"]');
    expect(within(panel).getByRole('heading', { level: 4 }).textContent).toContain('Study lamp');
    expect(panel.querySelectorAll('[data-home-channels-preview-rule="held"]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain(TOKEN.writer);
    fireEvent.click(within(panel).getByRole('button', { name: CW.preview.confirm }));
    await found('[data-home-setup-saved="saved"]');
    expect(confirms(sent)).toEqual([
      expect.objectContaining({ call: 'devices.channels', confirm: TOKEN.writer }),
    ]);
    expect(document.querySelector('[data-home-setup-confirm]')).toBeNull();
  });

  it('offers Try again after a lost answer, sending the same request once more', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      'devices.channels writer.confirm': (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return writerSaved(input.request, true);
      },
    });
    show(<ChannelReview ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await found('[data-home-channels-choose="study-lamp"]'));
    fireEvent.click(await found('[data-home-setup-confirm]'));
    fireEvent.click(await found('[data-home-setup-try-again]'));
    await found('[data-home-setup-saved="again"]');
    const [first, again] = confirms(sent);
    expect(again?.request).toBe(first?.request);
    expect(again?.confirm).toBe(first?.confirm);
  });

  it('cancels a preview without sending anything', async () => {
    const { app, sent } = homeBox();
    show(<ChannelReview ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await found('[data-home-channels-choose="study-lamp"]'));
    fireEvent.click(await found('[data-home-setup-cancel]'));
    await waitFor(() => expect(document.querySelector('[data-home-setup-preview]')).toBeNull());
    expect(confirms(sent)).toEqual([]);
  });

  it('says a refused preview and offers no Confirm', async () => {
    const { app } = homeBox({
      'devices.channels writer.preview': () => ({ status: 'refused', why: 'not_claimant', revision: REV }),
    });
    show(<ChannelReview ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await found('[data-home-channels-choose="study-lamp"]'));
    await found('[data-home-setup-refused="not_claimant"]');
    expect(document.querySelector('[data-home-setup-confirm]')).toBeNull();
  });
});

describe('local push setup', () => {
  it('adds a ready device at Ask me after a preview that fits, once', async () => {
    const { app, sent } = homeBox();
    show(<PushSetup ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await found(`[data-home-push-add="${REF.plug}"]`));
    fireEvent.click(await found(`[data-home-push-ask="${REF.plug}"]`));
    // An unclear identity is never offered.
    expect(document.querySelector(`[data-home-push-add="${REF.motion}"]`)).toBeNull();
    fireEvent.click(await found('[data-home-push-preview-add]'));
    const panel = await found('[data-home-setup-preview="push"]');
    expect(panel.querySelector('[data-home-push-preview-fits="yes"]')).not.toBeNull();
    const preview = sent.find((s) => s.action === 'preview');
    expect(preview?.change).toEqual({
      kind: 'add',
      candidates: [{ candidate: REF.plug, write: true }],
    });
    fireEvent.click(within(panel).getByRole('button', { name: CW.preview.confirm }));
    await found('[data-home-setup-saved]');
    expect(confirms(sent)).toHaveLength(1);
  });

  it('offers nothing to confirm when the change doesn’t fit', async () => {
    const { app } = homeBox({ 'push.setup preview': (input) => pushPreview(input.change, false) });
    show(<PushSetup ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await found(`[data-home-push-add="${REF.plug}"]`));
    fireEvent.click(await found('[data-home-push-preview-add]'));
    const panel = await found('[data-home-setup-preview="push"]');
    expect(panel.querySelector('[data-home-push-preview-fits="no"]')).not.toBeNull();
    expect(panel.querySelector('[data-home-setup-confirm]')).toBeNull();
  });

  it('changes a node’s key by name through a preview', async () => {
    const { app, sent } = homeBox();
    show(<PushSetup ctx={ctxOf(hereOf(app))} />);
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(PW.sections.connections) }));
    const pick = await found<HTMLSelectElement>(`[data-home-push-key-pick="${REF.node}"]`);
    expect([...pick.options].map((o) => o.value)).not.toContain(REF.key);
    fireEvent.change(pick, { target: { value: REF.keyNext } });
    fireEvent.click(await found(`[data-home-push-key-set="${REF.node}"]`));
    await found('[data-home-setup-preview="push"]');
    expect(sent.find((s) => s.action === 'preview')?.change).toEqual({
      kind: 'key.set',
      node: REF.node,
      key: REF.keyNext,
    });
    expect(document.body.textContent).not.toContain(TOKEN.push);
  });
});

describe('in Dutch', () => {
  it('names the parts in Dutch', async () => {
    const { app } = homeBox();
    show(<PushSetup ctx={ctxOf(hereOf(app), 'nl')} />);
    const nl = homePushWords('nl');
    await screen.findByRole('tab', { name: new RegExp(nl.sections.connections) });
    expect(nl.sections.connections).not.toBe(PW.sections.connections);
    await act(async () => {});
  });
});
