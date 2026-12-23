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
import { createFakeBring, type FakeBring, type FakeBringOptions } from './fakeBringAlong';
import type { FakeHelpChat } from './fakeConnectorHelp';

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
