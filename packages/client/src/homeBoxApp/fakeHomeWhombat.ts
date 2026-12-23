/**
 * One made-up Whombat of the person's own with the session an app holds with it: whose it is, its private Chat, what it is
 * connected to (`fakeBringAlong.ts`) and the assistant that helps on a connector's page (`fakeConnectorHelp.ts`). Both apps'
 * demos and the tests use it, over the same calls a real session makes.
 */
import { DEFAULT_PREFERENCES } from '@whombat/core';
import { HOME_API } from '@whombat/home-api/v2';
import { KEYS } from '@whombat/home-api/v2/examples';
import { HOME_CONNECTOR_HELP_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import type {
  ApplianceSession,
  ConnectionState,
  OperationInput,
  SubscriptionHandlers,
} from '../session/types';
import type { BringPasskeys } from './bringAlongRun';
import type { FakeHomeApp } from './fake';
import {
  createFakeBring,
  createFakeTouch,
  FAKE_BRING_CONNECTIONS,
  type FakeBring,
  type FakeBringOptions,
} from './fakeBringAlong';
import { createFakeHelpChat, type FakeHelpChat } from './fakeConnectorHelp';

export interface FakeHomeWhombatOptions {
  device?: string;
  name?: string;
  /** Its PeerId. */
  peer?: string;
  role?: 'owner' | 'member';
  /** The session minor it speaks; below 145 it neither names connections nor helps on a page. */
  minor?: number;
  bring?: Omit<FakeBringOptions, 'endpoint'>;
  chat?: FakeHelpChat;
}

const at = '2026-12-19T10:00:00.000Z';
const CHAT = 'cnv_chat';

export function createFakeHomeWhombat(options: FakeHomeWhombatOptions = {}) {
  const role = options.role ?? 'owner';
  const peer = options.peer ?? KEYS.maraWhombat;
  const { chat } = options;
  /** This app's key in the session with it. */
  const endpoint = KEYS.maraBrowser;
  const bring: FakeBring | null = options.bring ? createFakeBring({ ...options.bring, endpoint }) : null;
  const calls: string[] = [];
  const states = new Set<(state: ConnectionState) => void>();
  let open = true;
  const info = {
    channel: 'app',
    account: { id: 'acc_mara', name: 'Mara', principals: [] },
    appliance: { id: peer, name: null },
    endpointId: 'ep_browser',
    authzGeneration: 1,
    protocol: { major: SESSION_PROTOCOL.major, minor: options.minor ?? HOME_CONNECTOR_HELP_MINOR },
  };
  const state = (): ConnectionState =>
    (open
      ? { status: 'open', info }
      : { status: 'reconnecting', attempt: 1, reason: 'offline', retryAt: 0 }) as ConnectionState;
  const say = (body: unknown, status = 200) => ({ status, body, requestId: 'req_fake' });

  async function call({ id }: { id: string }, input: OperationInput) {
    calls.push(id);
    if (!open) throw new Error('closed');
    switch (id) {
      case 'me.get':
        return say({
          account: { id: 'acc_mara', email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
          preferences: DEFAULT_PREFERENCES,
          memberships: [
            { burrowId: 'bur_home', burrowSlug: 'home', burrowName: 'Home', role, principalId: 'prn_mara' },
          ],
        });
      case 'chats.list':
        return say({
          chats: [
            {
              id: CHAT,
              title: 'Dusty',
              default: true,
              homeAssistantId: 'prn_dusty',
              homeConnectors: true,
              room: 'chat',
              unread: 0,
              lastAt: null,
            },
          ],
        });
      default: {
        const answer = chat?.answer(id, input);
        if (!answer) throw new Error(`The made-up Whombat has no ${id}`);
        return say(answer.body, answer.status);
      }
    }
  }
  async function invoke(op: string, input: unknown) {
    const { call: name, input: asked } = input as { call: string; input: unknown };
    calls.push(op === 'homeBox.call' ? name : op);
    if (!open) throw new Error('closed');
    if (op !== 'homeBox.call') throw new Error(`The made-up Whombat has no ${op}`);
    if (role !== 'owner')
      return say({ ok: false, api: HOME_API, error: { code: 'not_allowed', need: 'owner' } });
    const answer = await bring?.answer(name, asked);
    return say({ api: HOME_API, ...(answer ?? { ok: false, error: { code: 'unknown_call', call: name } }) });
  }

  const session = {
    state,
    onState(listener: (s: ConnectionState) => void) {
      states.add(listener);
      return () => {
        states.delete(listener);
      };
    },
    onNotice: () => () => {},
    connect() {},
    reconnectNow() {},
    call,
    invoke,
    subscribe(topics: readonly string[], handlers: SubscriptionHandlers) {
      const off = chat?.follow(topics, handlers, () => open);
      return { setTopics() {}, close: () => off?.() };
    },
  } as unknown as ApplianceSession;
  const source: HaWhombatSource = {
    device: options.device ?? 'fixture-whombat',
    name: options.name ?? 'Burrow HQ',
    owner: role === 'owner',
    session,
    peer,
    ...(role === 'member' && { member: true }),
  };
  return {
    source,
    session,
    endpoint,
    bring,
    /** The calls it was asked, by name. */
    calls,
    /** It goes away, or comes back. */
    setOpen(on: boolean) {
      if (open === on) return;
      open = on;
      for (const l of [...states]) l(state());
      if (on) chat?.back();
    },
  };
}
export type FakeHomeWhombat = ReturnType<typeof createFakeHomeWhombat>;

/* What a demo shows ------------------------------------------------------------------------------------------------- */

/**
 * - `choose`: nothing is chosen yet, and the Whombat is there to pick, to bring from and to ask.
 * - `nopasskey`: the same, for a person without a passkey on it, so only what takes no login comes.
 * - `newpasskey`: the same, for a person whose only passkey was added today, which doesn't count yet.
 * - `later`: it was chosen before with coming along switched on, so Home opens with a notice and an offer.
 * - `renew`: chosen before, and the cameras' login in Home stopped working.
 * - `older`: it needs an update for any of this.
 */
export const FAKE_BRING_STORIES = ['choose', 'nopasskey', 'newpasskey', 'later', 'renew', 'older'] as const;
export type FakeBringStory = (typeof FAKE_BRING_STORIES)[number];
export const isFakeBringStory = (value: unknown): value is FakeBringStory =>
  typeof value === 'string' && (FAKE_BRING_STORIES as readonly string[]).includes(value);

export interface FakeBringDemo {
  whombat: FakeHomeWhombat;
  /** What the hooks take: the person's Whombats, this app's key there and a passkey that says yes. */
  sources: readonly HaWhombatSource[];
  endpoint: string;
  passkeys: BringPasskeys;
}

/** The made-up home's own Whombat for one story, with an assistant that answers on the page after a moment. */
export function createFakeBringDemo(
  app: Pick<FakeHomeApp, 'session' | 'connectionBecame'>,
  story: FakeBringStory,
  options: { device: string; name: string; now?: () => Date; lang?: () => 'en' | 'nl'; answerMs?: number },
): FakeBringDemo {
  const { device, name, now, lang } = options;
  const whombat = createFakeHomeWhombat({
    device,
    name,
    ...(story === 'older' && { minor: HOME_CONNECTOR_HELP_MINOR - 1 }),
    bring: {
      connections: Object.values(FAKE_BRING_CONNECTIONS),
      ...(now && { now }),
      ...(story === 'nopasskey' && { passkeys: [] }),
      ...(story === 'newpasskey' && { passkeyIsNew: true }),
    },
    chat: createFakeHelpChat({ ms: options.answerMs ?? 1_800, ...(now && { now }), ...(lang && { lang }) }),
  });
  if (story === 'later' || story === 'renew') void chosenBefore();
  return {
    whombat,
    sources: [whombat.source],
    endpoint: whombat.endpoint,
    passkeys: { platform: createFakeTouch().platform },
  };

  async function chosenBefore() {
    const { revision } = await app.session.call('assistant.choice', { action: 'read' });
    await app.session.call('assistant.choice', {
      action: 'set',
      revision,
      choice: {
        kind: 'chosen',
        pin: {
          device,
          appliance: whombat.source.peer as string,
          account: 'acc_mara',
          assistant: 'prn_dusty',
          name,
          assistantName: 'Dusty',
        },
        rights: { read: true, suggest: true, control: false },
        bring: { on: story === 'later', handled: [] },
      },
    });
    if (story !== 'renew') return;
    const out = await app.session.call('connections.setup', { action: 'summary' });
    const cameras =
      out.status === 'summary' &&
      out.summary.connections.find((c) => c.address === FAKE_BRING_CONNECTIONS.protect.candidate.address);
    if (cameras) app.connectionBecame(cameras.connection, { state: 'auth' });
  }
}
