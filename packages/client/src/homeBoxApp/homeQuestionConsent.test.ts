/**
 * The person's assistant choice decides every step of Ask from Home (PAPP-18, 19): read again on the Home box right
 * before the question is shared, before its suggestion is shown for review and before a confirmed one is applied.
 * Off, another Whombat, rights narrowed, a newer revision or no answer from the Home box stops it, and nothing is
 * shared or changed; nothing chosen or Skip for now lets the person pick one of their own Whombats.
 */
import {
  DEFAULT_PREFERENCES,
  type HomeConnectorRequest,
  type HomeTopic,
  Message,
  type ThreadView,
} from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { ApplianceSession } from '../session/types';
import { type HomeAgentRights, memoryHomeAgentLinkStore } from './agentLink';
import { createFakeHomeApp } from './fake';
import { OFFICE, STUDIO } from './fakeAgentWhombats';
import {
  askFromHome,
  type ConnectorQuestionFacts,
  connectorQuestionSnapshot,
  HOME_REVIEW_MS,
  HomeConsentRefused,
  type HomeShare,
  homeAskOffered,
  homeConnectorHomes,
  homeConnectorOffer,
  homeDestinations,
  homeOffer,
  reviewHomeConnector,
  reviewHomeOffer,
} from './homeQuestion';
import { HOME_ROUTINE_WHOLE_HOME, homeRoutineSnapshot } from './homeRoutine';
import { type HomeSnapshot, homeIdentity, homeQuestionText, homeSnapshot } from './homeSnapshot';
import { homeWebPath } from './homeWebHandoff';

const at = '2026-12-19T10:00:00.000Z';
const owner = 'prn_mara';
const dusty = 'prn_dusty';
const room = 'cnv_chat';
const active = () => true;
const ALL: HomeAgentRights = { read: true, suggest: true, control: true };
const SUGGEST: HomeAgentRights = { read: true, suggest: true, control: false };
const READ: HomeAgentRights = { read: true, suggest: false, control: false };
let seq = 0;

/** One of the person's Whombats: its session, its private Chat with Dusty, and the thread a question starts. */
function whombat(device: string, peer: string) {
  const id = `msg_root${++seq}`;
  const auth = {
    channel: 'app',
    account: { id: 'acc_mara' },
    appliance: { id: peer },
    endpointId: 'ep_browser',
    authzGeneration: 1,
  };
  const capabilities = { homeConnectors: true as true | undefined, homeAssistantId: dusty };
  const message = (topic: HomeTopic, text: string, connector?: HomeConnectorRequest) =>
    Message.parse({
      id,
      text,
      conversationId: room,
      authorId: owner,
      createdAt: at,
      editedAt: null,
      mentions: [],
      attachments: [],
      reactions: [],
      threadRootId: null,
      replyCount: 0,
      lastReplyAt: null,
      threadParticipantIds: [],
      clientId: null,
      card: {
        kind: 'pill',
        text: 'Whombat Home',
        tone: 'neutral',
        homeQuestion: topic,
        ...(connector && { homeConnectorRequest: connector }),
      },
    });
  const thread: ThreadView = {
    root: message('control', ''),
    conversationId: room,
    replies: [],
    where: 'Chat',
    topic: null,
    more: null,
  };
  const started: string[] = [];
  const call = vi.fn(
    async (
      ep: { id: string },
      input: { body: { homeQuestion: { topic: HomeTopic; connector?: HomeConnectorRequest }; text: string } },
    ) => {
      switch (ep.id) {
        case 'me.get':
          return {
            status: 200,
            body: {
              account: { id: 'acc_mara', email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
              preferences: DEFAULT_PREFERENCES,
              memberships: [
                {
                  burrowId: 'bur_home',
                  burrowSlug: 'home',
                  burrowName: 'Home',
                  role: 'owner',
                  principalId: owner,
                },
              ],
            },
          };
        case 'chats.list':
          return {
            status: 200,
            body: {
              chats: [
                {
                  id: room,
                  title: 'Dusty',
                  default: true,
                  ...capabilities,
                  room: 'chat',
                  unread: 0,
                  lastAt: null,
                },
              ],
            },
          };
        case 'chats.start':
          started.push(input.body.text);
          thread.root = message(
            input.body.homeQuestion.topic,
            input.body.text,
            input.body.homeQuestion.connector,
          );
          return {
            status: 201,
            body: {
              message: thread.root,
              conversation: {
                id: room,
                burrowId: 'bur_home',
                kind: 'dm',
                slug: 'chat',
                title: 'Chat',
                topic: '',
                actions: [],
                prNumber: null,
                repoId: null,
                createdAt: at,
                lastMessageAt: null,
              },
            },
          };
        case 'messages.thread':
          return { status: 200, body: thread };
        default:
          throw new Error(ep.id);
      }
    },
  );
  const session = { state: () => ({ status: 'open', info: auth }), call } as unknown as ApplianceSession;
  return {
    session,
    thread,
    started,
    capabilities,
    call,
    source: { session, owner: true, name: device, device },
  };
}

const pin = (device: string, appliance: string) => ({
  device,
  appliance,
  account: 'acc_mara',
  assistant: dusty,
  name: device,
  assistantName: 'Dusty',
});
const chosen = (rights: HomeAgentRights, where = pin('dev_office', OFFICE)) => ({
  kind: 'chosen' as const,
  pin: where,
  rights,
});

async function home() {
  const app = createFakeHomeApp({ health: 'fine' });
  const api = app.session;
  const before = api.state();
  const way = (await api.call('me', {})).ways.find((w) => w.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test app');
  const state: typeof before = { ...before, route: 'own_link', way: way.way };
  vi.spyOn(api, 'state').mockImplementation(() => state);
  const real = api.call.bind(api) as (name: string, input: unknown) => Promise<unknown>;
  const calls = vi.spyOn(api, 'call');
  const office = whombat('dev_office', OFFICE);
  const studio = whombat('dev_studio', STUDIO);
  const destinations = await homeDestinations([office.source, studio.source]);
  const to = (device: string) => {
    const d = destinations.find((x) => x.id === device);
    if (!d) throw new Error(`no destination ${device}`);
    return d;
  };
  /** The person's choice, written on another of their devices over what the Home box holds now. */
  const choose = async (choice: Record<string, unknown>) => {
    const { revision } = (await real('assistant.choice', { action: 'read' })) as { revision: string | null };
    await real('assistant.choice', { action: 'set', revision, choice });
  };
  const share = (
    topic: HomeTopic,
    snapshot: HomeSnapshot,
    device = 'dev_office',
    extra = false,
  ): HomeShare => ({
    connection: app.connection,
    who: homeIdentity(api),
    homeName: 'My house',
    destination: to(device),
    topic,
    question: 'Please switch it off.',
    snapshot,
    target:
      topic === 'control' || topic === 'rule' ? snapshot.targets.find((t) => t.word === 'on') : undefined,
    extra,
    made: Date.now(),
    consent: { local: memoryHomeAgentLinkStore() },
  });
  const device = () => homeSnapshot(api, { device: 'kitchen-ceiling' });
  /** The assistant's answer in the thread, then the review the person opens from it. */
  const answer = (w: ReturnType<typeof whombat>, root: string, card: Record<string, unknown>) => {
    w.thread.replies = [
      {
        ...w.thread.root,
        id: 'msg_suggest',
        authorId: dusty,
        threadRootId: root,
        card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', ...card },
      } as Message,
    ];
    const offer = homeOffer(w.session, w.thread);
    if (!offer) throw new Error('no offer');
    return () => reviewHomeOffer(offer, w.session, app.connection, active);
  };
  const writes = () => calls.mock.calls.filter(([name]) => name === 'control' || name === 'rules.save');
  return { app, api, real, calls, office, studio, choose, share, device, answer, writes };
}

const refusal = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HomeConsentRefused);
  return (error as HomeConsentRefused).why;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Ask from Home under the person’s assistant choice', () => {
  it('asks the chosen assistant, reviews and applies exactly once while the choice stays as it was', async () => {
    const h = await home();
    await h.choose(chosen(ALL));
    const root = await askFromHome(h.share('control', await h.device()), active);
    expect(h.office.started).toHaveLength(1);
    const review = await h.answer(h.office, root, { homeProposal: { kind: 'control', value: false } })();
    expect(h.writes()).toHaveLength(0);
    expect(await review.confirm()).toBe('confirmed');
    expect(h.writes()).toHaveLength(1);
  });

  it('shares nothing when it is off or names another Whombat, and lets the person pick when nothing is chosen or skipped', async () => {
    const h = await home();
    const snapshot = await h.device();
    await h.choose({ kind: 'off' });
    expect(await refusal(askFromHome(h.share('device', snapshot), active))).toBe('off');
    await h.choose(chosen(ALL, pin('dev_studio', STUDIO)));
    expect(await refusal(askFromHome(h.share('device', snapshot, 'dev_office'), active))).toBe('other');
    expect(h.office.started).toEqual([]);
    expect(await askFromHome(h.share('device', snapshot, 'dev_studio'), active)).toBeTruthy();
    await h.choose({ kind: 'skipped' });
    expect(await askFromHome(h.share('device', snapshot, 'dev_office'), active)).toBeTruthy();
    await h.choose({ kind: 'unset' });
    expect(await askFromHome(h.share('device', snapshot, 'dev_office'), active)).toBeTruthy();
    expect([h.office.started.length, h.studio.started.length]).toEqual([2, 1]);
  });

  it('narrows the topics to the rights, and sends readings only under the same revision of the choice', async () => {
    const h = await home();
    const snapshot = await h.device();
    await h.choose(chosen(READ));
    expect(await refusal(askFromHome(h.share('control', snapshot), active))).toBe('right');
    expect(await refusal(askFromHome(h.share('rule', snapshot), active))).toBe('right');
    expect(h.office.started).toEqual([]);
    // The choice changes between the read for the question and the one for its readings: nothing goes.
    let reads = 0;
    h.calls.mockImplementation((async (name: string, input: unknown) => {
      if (name === 'assistant.choice' && (input as { action: string }).action === 'read' && ++reads === 2)
        await h.choose(chosen(READ));
      return h.real(name, input);
    }) as never);
    expect(await refusal(askFromHome(h.share('device', snapshot, 'dev_office', true), active))).toBe('stale');
    expect(h.office.started).toEqual([]);
    h.calls.mockRestore();
    expect(await askFromHome(h.share('device', snapshot, 'dev_office', true), active)).toBeTruthy();
    expect(h.office.started).toHaveLength(1);
    expect(
      homeAskOffered(
        { kind: 'chosen', pin: pin('dev_office', OFFICE), rights: READ, at },
        { kind: 'device', device: 'x' },
      ),
    ).toEqual(['device']);
    expect(homeAskOffered({ kind: 'off', at }, { kind: 'energy', period: 'day', day: '2026-12-19' })).toEqual(
      [],
    );
    expect(homeAskOffered(null, { kind: 'rule' })).toEqual([]);
    expect(homeAskOffered({ kind: 'skipped', at }, { kind: 'rule' })).toEqual(['routine', 'rule']);
  });

  it('shows no suggestion for review once the choice is switched, demoted or rewritten', async () => {
    for (const change of ['off', 'other', 'demoted', 'rewritten'] as const) {
      const h = await home();
      await h.choose(chosen(ALL));
      const root = await askFromHome(h.share('control', await h.device()), active);
      const review = h.answer(h.office, root, { homeProposal: { kind: 'control', value: false } });
      if (change === 'off') await h.choose({ kind: 'off' });
      if (change === 'other') await h.choose(chosen(ALL, pin('dev_studio', STUDIO)));
      if (change === 'demoted') await h.choose(chosen(SUGGEST));
      if (change === 'rewritten') await h.choose(chosen(ALL));
      expect(await refusal(review()), change).toBe(
        change === 'rewritten' ? 'stale' : change === 'demoted' ? 'right' : change,
      );
      expect(h.writes(), change).toHaveLength(0);
    }
  });

  it('applies nothing when the choice changes or Home can’t answer between review and confirm', async () => {
    for (const change of ['demoted', 'rewritten', 'lost', 'closed'] as const) {
      const h = await home();
      await h.choose(chosen(ALL));
      const root = await askFromHome(h.share('control', await h.device()), active);
      const review = await h.answer(h.office, root, { homeProposal: { kind: 'control', value: false } })();
      if (change === 'demoted') await h.choose(chosen(SUGGEST));
      if (change === 'rewritten') await h.choose(chosen(ALL));
      if (change === 'lost')
        h.calls.mockImplementation((async (name: string, input: unknown) => {
          if (name === 'assistant.choice')
            throw new HomeBoxV2Error({ code: 'unreachable', since: new Date(0).toISOString() });
          return h.real(name, input);
        }) as never);
      if (change === 'closed')
        vi.spyOn(h.app.connection, 'state').mockReturnValue({
          phase: 'closed',
          why: 'unreachable',
          since: at,
          retryAt: null,
        });
      expect(await review.confirm(), change).toBe('refused');
      expect(await review.confirm(), change).toBe('changed');
      expect(h.writes(), change).toHaveLength(0);
    }
  });

  it('saves a routine switched off under the right to suggest, and only while the choice stays', async () => {
    const h = await home();
    await h.choose(chosen(SUGGEST));
    const snapshot = await homeRoutineSnapshot(h.api, HOME_ROUTINE_WHOLE_HOME);
    const light = snapshot.targets.findIndex((t) => t.kind === 'light' && t.range.kind === 'on');
    const routine = {
      homeRoutine: {
        name: 'Leaving home',
        when: { on: 'presence', who: 'everyone', change: 'leaves' },
        steps: [
          { do: 'set', control: `c${light + 1}`, value: false },
          { do: 'mode', to: 'away' },
        ],
        missing: ['alarm'],
      },
    };
    const ask = () => askFromHome({ ...h.share('rule', snapshot), target: undefined }, active);
    const review = await h.answer(h.office, await ask(), routine)();
    expect(review.routine?.missing).toHaveLength(1);
    expect(await review.confirm()).toBe('saved');
    expect(h.writes()).toEqual([['rules.save', { draft: expect.any(String) }]]);
    // The same routine, with the assistant narrowed to reading on another device before the person confirms.
    const again = await h.answer(h.office, await ask(), routine)();
    await h.choose(chosen(READ));
    expect(await again.confirm()).toBe('refused');
    expect(h.writes()).toHaveLength(1);
    expect(await refusal(ask())).toBe('right');
  });
});

async function connectorHome() {
  const h = await home();
  await h.choose(chosen(SUGGEST));
  const { thread, session } = h.office;
  const facts: ConnectorQuestionFacts = {
    familyId: 'local-hue',
    family: 'Philips Hue',
    evidence: 'family',
    requires: ['bridge', 'button'],
    allowed: true,
    equipment: [
      { id: 'target-up', name: 'Upstairs' },
      { id: 'target-down', name: 'Downstairs' },
    ],
    devices: [{ id: 'local-light', name: 'Ceiling' }],
    rooms: [{ id: 'local-room', name: 'Hall' }],
    revision: 'local-step',
  };
  const read = vi.fn(async () => facts);
  const preview = (intent: HomeConnectorRequest['intent'], locale = 'en') =>
    connectorQuestionSnapshot(h.api, { kind: 'connector', intent, read }, locale);
  const share = (snapshot: HomeSnapshot, locale = 'en', extra = false) => ({
    ...h.share('device', snapshot, 'dev_office', extra),
    locale,
    question: locale === 'nl' ? 'Help me met Hue.' : 'Help me connect Hue.',
  });
  const reply = (proposal: unknown) => {
    thread.replies = [
      Message.parse({
        ...thread.root,
        id: 'msg_reply',
        authorId: dusty,
        threadRootId: thread.root.id,
        createdAt: new Date().toISOString(),
        text: 'Open in Home',
        card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', homeConnector: proposal },
      }),
    ];
    return homeConnectorOffer(session, thread);
  };
  const input = {
    session,
    box: h.app.connection.box,
    connection: h.app.connection,
    device: 'dev_office',
    local: memoryHomeAgentLinkStore(),
    active,
  };
  const go = async (intent: 'start' | 'resume' | 'place') => {
    await askFromHome(share(await preview(intent)), active);
    const offer = reply(
      intent === 'place'
        ? { intent, suggestions: [{ device: 1, name: 'Plafondlamp', room: 1 }] }
        : { intent },
    );
    if (!offer) throw new Error('no connector offer');
    return offer;
  };
  return { ...h, facts, read, preview, share, reply, go, input, thread, session };
}

describe('connector questions in private Chat', () => {
  it('sends only reviewed facts, in the chosen language, never equipment ids, addresses or the setup step', async () => {
    const h = await connectorHome();
    const nl = await h.preview('start', 'nl');
    expect(nl.info).toContain('koppelknop');
    expect(nl.info).toContain('bridge');
    expect((await h.preview('compatibility')).info).toContain('pairing button');
    for (const text of [
      '123 456',
      'Hue 0123',
      'Hue ١٢–٣٤',
      'My pincode',
      'House.knxproj',
      'bridge.local',
      'wachtwoord',
    ]) {
      expect(homeQuestionText('device', text, nl, false)).toBeNull();
    }
    await askFromHome(h.share(nl, 'nl'), active);
    const payload = h.office.call.mock.calls.find(([ep]) => ep.id === 'chats.start')?.[1].body;
    expect(payload?.text).toBe(homeQuestionText('device', 'Help me met Hue.', nl, false));
    expect(payload?.homeQuestion.connector).toMatchObject({
      intent: 'start',
      family: 'Philips Hue',
      matches: 2,
    });
    expect(JSON.stringify(payload)).not.toMatch(/local-|target-|Downstairs|Hall|Ceiling/);
    const path = homeWebPath(h.input.box, {
      kind: 'connector',
      intent: 'start',
      read: h.read,
      question: 'Private',
    });
    expect(path).toBe(`/homebox/${h.input.box}/connectors`);
  });

  it('requires a bridge choice before a single hand-off. A second card or stale mapping cannot use it', async () => {
    const h = await connectorHome();
    const offer = await h.go('start');
    expect(homeConnectorHomes(offer, [{ box: h.input.box }, { box: 'other' }]).choices).toEqual([
      { box: h.input.box },
    ]);
    expect(homeConnectorOffer(h.studio.session, h.thread)).toBeNull();
    await expect(reviewHomeConnector(offer, { ...h.input, box: 'other' })).rejects.toThrow();
    const review = await reviewHomeConnector(offer, h.input);
    const duplicate = await reviewHomeConnector(offer, h.input);
    const accept = vi.fn();
    expect(review.equipment).toHaveLength(2);
    expect(review.family).toBe('Philips Hue');
    await expect(duplicate.confirm(null, active, accept)).rejects.toThrow();
    expect(accept).not.toHaveBeenCalled();
    await review.confirm('target-down', active, accept);
    expect(accept).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: 'local-hue',
        revision: 'local-step',
        equipment: { id: 'target-down', name: 'Downstairs' },
      }),
    );
    await expect(review.confirm('target-down', active, accept)).rejects.toThrow();
    expect(homeConnectorOffer(h.session, h.thread)).toBeNull();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(h.calls.mock.calls.every(([name]) => name === 'me' || name === 'assistant.choice')).toBe(true);
  });

  it('shares names only by choice and maps positions back to reviewed devices and rooms locally', async () => {
    const h = await connectorHome();
    expect((await h.preview('place')).connector?.request.allowed).toBe(false);
    h.facts.equipment = [{ id: 'target-down', name: 'Downstairs' }];
    const preview = await h.preview('place');
    expect(preview.info).not.toMatch(/Hall|Ceiling/);
    expect(preview.extra).toContain('1. Hall');
    expect(preview.extra).toContain('1. Ceiling');
    h.facts.rooms = [{ id: 'local-room', name: '10.100.0.4' }];
    const privateRoom = await h.preview('place');
    expect(privateRoom.extra).toBe(privateRoom.info);
    h.facts.rooms = [{ id: 'local-room', name: 'Hall' }];
    const offer = await h.go('place');
    const review = await reviewHomeConnector(offer, h.input);
    expect(review.placements).toEqual([
      {
        device: { id: 'local-light', name: 'Ceiling' },
        name: 'Plafondlamp',
        room: { id: 'local-room', name: 'Hall' },
      },
    ]);
    // Even identical text in the second room would place the light elsewhere.
    h.facts.rooms = [{ id: 'new-room', name: 'Hall' }];
    const accept = vi.fn();
    await expect(review.confirm('target-down', active, accept)).rejects.toThrow();
    expect(accept).not.toHaveBeenCalled();
  });

  it('keeps an unverified model advice-only, refuses a changed preview and checks rights before sharing', async () => {
    const h = await connectorHome();
    const preview = await h.preview('start');
    h.facts.revision = 'new-step';
    await expect(askFromHome(h.share(preview), active)).rejects.toThrow();
    await h.choose(chosen(READ));
    expect(await refusal(askFromHome(h.share(await h.preview('resume')), active))).toBe('right');
    expect(h.office.started).toEqual([]);
    await askFromHome(h.share(await h.preview('find')), active);
    expect(h.reply({ intent: 'start' })).toBeNull();
    await h.choose(chosen(SUGGEST));
    h.facts.evidence = 'unverified';
    const model = await h.preview('start');
    expect(model.connector?.request.allowed).toBe(false);
    await askFromHome(h.share(model), active);
    expect(h.reply({ intent: 'start' })).toBeNull();
  });

  it('does not send a connector preview to an older Whombat', async () => {
    const h = await connectorHome();
    h.office.capabilities.homeConnectors = undefined;
    const dest = (await homeDestinations([h.office.source]))[0];
    if (!dest) throw new Error('no legacy destination');
    await expect(
      askFromHome({ ...h.share(await h.preview('start')), destination: dest }, active),
    ).rejects.toThrow();
    expect(h.office.started).toEqual([]);
  });

  it('can explain a setup without a current step but cannot offer to resume it', async () => {
    const h = await connectorHome();
    delete h.facts.revision;
    const snapshot = await h.preview('resume');
    expect(snapshot.connector?.request.allowed).toBe(false);
    await askFromHome(h.share(snapshot), active);
    expect(h.reply({ intent: 'resume' })).toBeNull();
  });

  it('rechecks the actor, assistant, revision, exact reply and current step at the moment of confirmation', async () => {
    for (const change of [
      'off',
      'right',
      'revision',
      'assistant',
      'person',
      'reply',
      'step',
      'expired',
    ] as const) {
      const h = await connectorHome();
      const offer = await h.go('resume');
      const review = await reviewHomeConnector(offer, h.input);
      const accept = vi.fn();
      if (change === 'off') await h.choose({ kind: 'off' });
      if (change === 'right') await h.choose(chosen(READ));
      if (change === 'revision') await h.choose(chosen(SUGGEST));
      if (change === 'assistant') h.office.capabilities.homeAssistantId = 'prn_another';
      if (change === 'person')
        h.calls.mockImplementation((async (name: string, input: unknown) =>
          name === 'me'
            ? { ...((await h.real(name, input)) as object), person: 'per_another' }
            : h.real(name, input)) as never);
      if (change === 'reply')
        h.thread.replies = [
          { ...h.thread.root, id: 'msg_later', threadRootId: h.thread.root.id, card: null },
        ];
      if (change === 'step') h.facts.revision = 'new-step';
      if (change === 'expired') vi.spyOn(Date, 'now').mockReturnValue(offer.until + HOME_REVIEW_MS);
      await expect(review.confirm('target-down', active, accept), change).rejects.toThrow();
      expect(accept, change).not.toHaveBeenCalled();
    }
  });

  it('starts from an ordinary Chat as a search only, asks which home, and never reads equipment or shares anything', async () => {
    const h = await connectorHome();
    h.thread.root = { ...h.thread.root, card: null, text: 'Help me connect Hue downstairs.' };
    const offer = h.reply({ intent: 'start', query: 'Hue' });
    if (!offer) throw new Error('no chat intent');
    expect(homeConnectorHomes(offer, [{ box: h.input.box }, { box: 'other' }]).selected).toBeNull();
    expect(h.calls).not.toHaveBeenCalled();
    const review = await reviewHomeConnector(offer, h.input);
    expect(review).toMatchObject({ query: 'Hue', familyId: null, equipment: [], placements: [] });
    const accept = vi.fn();
    await review.confirm(null, active, accept);
    expect(accept).toHaveBeenCalledOnce();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.office.started).toEqual([]);
    expect(h.calls.mock.calls.every(([name]) => name === 'me' || name === 'assistant.choice')).toBe(true);
    expect(h.reply({ intent: 'place', suggestions: [{ device: 1, room: 1 }] })).toBeNull();
  });

  it('never sends a Chat search to the wrong assistant, a stale thread or a home that opted out', async () => {
    const h = await connectorHome();
    h.thread.root = { ...h.thread.root, card: null };
    const offer = h.reply({ intent: 'compatibility', query: 'Hue' });
    if (!offer) throw new Error('no chat intent');
    await h.choose(chosen(ALL, pin('dev_studio', STUDIO)));
    expect(await refusal(reviewHomeConnector(offer, h.input))).toBe('other');
    await h.choose({ kind: 'off' });
    expect(await refusal(reviewHomeConnector(offer, h.input))).toBe('off');
    h.thread.root.editedAt = new Date().toISOString();
    expect(homeConnectorOffer(h.session, h.thread)).toBeNull();
  });
});
