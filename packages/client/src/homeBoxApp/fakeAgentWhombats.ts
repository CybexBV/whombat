/**
 * The person's Whombats as the agent link's tests see them: each a session that answers `me` and the private Chat the
 * way a Whombat does, as owner or member, with or without an assistant for Home. Only for tests and fixtures.
 */
import { DEFAULT_PREFERENCES } from '@whombat/core';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import { fakePeerId } from '../session/fake';
import type { ApplianceSession, ConnectionState } from '../session/types';

const at = '2026-12-19T10:00:00.000Z';
export const OFFICE = fakePeerId('office');
export const STUDIO = fakePeerId('studio');
export const LINDEN = fakePeerId('linden');

export interface FakeAgentWhombat {
  session: ApplianceSession;
  source: HaWhombatSource;
  /** The calls its session was asked, by endpoint id. */
  calls: string[];
  setStatus(status: ConnectionState['status']): void;
  setAssistant(assistant: string | null): void;
}

/** One Whombat: its session answers as `role` (owner by default) with the assistant `assistant` (`prn_dusty`). */
export function whombat(input: {
  device: string;
  peer: string;
  role?: 'owner' | 'member';
  assistant?: string | null;
  account?: string;
  status?: ConnectionState['status'];
  name?: string;
}): FakeAgentWhombat {
  let status = input.status ?? 'open';
  let assistant = input.assistant === undefined ? 'prn_dusty' : input.assistant;
  const account = input.account ?? 'acc_mara';
  const calls: string[] = [];
  const call = async (ep: { id: string }) => {
    calls.push(ep.id);
    if (status !== 'open') throw new Error('closed');
    switch (ep.id) {
      case 'me.get':
        return {
          status: 200,
          body: {
            account: { id: account, email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
            preferences: DEFAULT_PREFERENCES,
            memberships: [
              {
                burrowId: 'bur_home',
                burrowSlug: 'home',
                burrowName: 'Home',
                role: input.role ?? 'owner',
                principalId: 'prn_mara',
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
                id: 'cnv_chat',
                title: 'Dusty',
                default: true,
                ...(assistant ? { homeAssistantId: assistant } : {}),
                room: 'chat',
                unread: 0,
                lastAt: null,
              },
            ],
          },
        };
      default:
        throw new Error(ep.id);
    }
  };
  const info = {
    channel: 'app',
    account: { id: account, name: 'Mara', principals: [] },
    appliance: { id: input.peer, name: null },
    endpointId: 'ep_browser',
    authzGeneration: 1,
    protocol: { major: 2, minor: 140 },
  };
  const session = {
    state: () => (status === 'open' ? { status: 'open', info } : { status, reason: 'offline' }),
    call,
  } as unknown as ApplianceSession;
  return {
    session,
    source: {
      device: input.device,
      name: input.name ?? 'Office',
      owner: (input.role ?? 'owner') === 'owner',
      session,
    },
    calls,
    setStatus(s) {
      status = s;
    },
    setAssistant(a) {
      assistant = a;
    },
  };
}
