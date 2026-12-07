/**
 * The phone's demo world answers as a Whombat does: in each world the demo can be opened as, every read below and every
 * page it links to (each thing on Home, each server, each thread in Chat) parses strictly with its endpoint's own
 * response schema. This is the one place that checks what the demo answers; the other tests here check what it does.
 */
import { type AnyEndpoint, api } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { createClock } from '../lib/time';
import { ADD_SERVER_CHAT_ID, HEAT_CHAT_ID, RESTART_APPROVAL } from './assistant';
import { FEEDBACK_ROOM_ID, ZFS_APPROVAL } from './chatChannel';
import { createFixtureServer, type FixtureServerOptions } from './fixture-server';
import { DOCKER_CHAT_ID, SERVER_ASKS_APPROVAL } from './serverAsks';

const B = '/burrows/burrow-hq';
type Read = readonly [AnyEndpoint, string];

const manage = (server: string, platform: string, guest?: string): Read[] => [
  ...(guest
    ? ['config.get', 'snapshot.list', 'backup.list', 'task.list'].map(
        (op): Read => [
          api.hosts.manageRead,
          `${B}/hosts/servers/${server}/manage?op=${op}&guestId=${encodeURIComponent(guest)}&platform=${platform}`,
        ],
      )
    : []),
  [api.hosts.manageRead, `${B}/hosts/servers/${server}/manage?op=choices&platform=${platform}`],
];

/** What both worlds answer the same way: Home, the servers and their machines, the connections, Settings. */
const COMMON: Read[] = [
  [api.conversations.bootstrap, `${B}/bootstrap`],
  [api.agent.get, `${B}/agent`],
  [api.home.overview, `${B}/home`],
  [api.watch.list, `${B}/watch?state=all`],
  [api.changes.list, `${B}/changes?limit=20`],
  [api.hosts.status, `${B}/hosts/status`],
  [api.hosts.fleet, `${B}/hosts/fleet`],
  [api.hosts.agentSettings, `${B}/hosts/agents/settings`],
  [api.hosts.listEnrollments, `${B}/hosts/enrollments?state=all`],
  [api.hosts.listGuests, `${B}/hosts/guests?server=pve-02`],
  [api.hosts.getGuest, `${B}/hosts/servers/pve-02/guests/pve%3A118`],
  [api.hosts.guestMetrics, `${B}/hosts/servers/pve-02/guests/pve%3A118/metrics?range=24h`],
  [api.hosts.getGuest, `${B}/hosts/servers/thetitan/guests/incus%3Awhombat-dev-box`],
  [api.hosts.getGuest, `${B}/hosts/servers/blackbox/guests/docker%3Aplex`],
  [api.hosts.getGuest, `${B}/hosts/servers/the-falcon/guests/libvirt%3Awin11-gaming`],
  [api.hosts.inspect, `${B}/hosts/servers/pve-02/inspect/updates`],
  ...manage('pve-02', 'pve', 'pve:118'),
  ...manage('thetitan', 'incus', 'incus:whombat-prod-box'),
  ...manage('the-falcon', 'libvirt', 'libvirt:win11-gaming'),
  [api.approvals.get, `${B}/approvals/${RESTART_APPROVAL}`],
  [api.approvals.get, `${B}/approvals/${SERVER_ASKS_APPROVAL}`],
  [api.connections.list, `${B}/connections`],
  [api.connections.catalog, '/connections/catalog'],
  [api.connectors.status, '/connectors'],
  ...['con_ha', 'con_unifi', 'con_hetzner', 'con_mail'].map(
    (id): Read => [api.connections.tools, `${B}/connections/${id}/tools`],
  ),
  [api.widgets.list, `${B}/widgets?thing=${encodeURIComponent('connection:con_ha')}`],
  [api.councils.setup, `${B}/councils/setup`],
];

const WORLDS: { name: string; options: Partial<FixtureServerOptions>; reads: Read[] }[] = [
  {
    name: 'the task chats of before Chat',
    options: { chat: false, si: true },
    reads: [
      ...COMMON,
      [api.chats.list, `${B}/chats`],
      [api.chats.list, `${B}/chats?subjectKind=server&subjectId=pve-02`],
      ...[HEAT_CHAT_ID, ADD_SERVER_CHAT_ID, DOCKER_CHAT_ID].flatMap((id): Read[] => [
        [api.conversations.get, `${B}/conversations/${id}`],
        [api.messages.list, `${B}/conversations/${id}/messages?limit=50`],
      ]),
    ],
  },
  {
    name: 'Chat with every extra the demo can show',
    options: {
      chat: true,
      si: true,
      tasks: true,
      watches: true,
      signIns: true,
      councils: true,
      delegation: 'working',
      code: true,
      services: true,
      localModel: true,
      webSearch: true,
      looks: true,
      finance: true,
    },
    reads: [
      ...COMMON,
      [api.chats.list, `${B}/chats`],
      [api.chats.threads, `${B}/chats/threads?room=feedback`],
      [api.chats.threads, `${B}/chats/threads?subjectKind=server&subjectId=pve-02&limit=1`],
      [api.chats.unread, `${B}/chats/unread?room=chat`],
      [api.chats.runtime, `${B}/chats/runtime`],
      [api.host.agents, `${B}/host/agents`],
      [api.conversations.get, `${B}/conversations/${FEEDBACK_ROOM_ID}`],
      [api.messages.list, `${B}/conversations/${FEEDBACK_ROOM_ID}/messages`],
      [api.approvals.get, `${B}/approvals/${ZFS_APPROVAL}`],
      [api.delegations.models, `${B}/delegations/models`],
      [api.prompts.list, `${B}/prompts`],
    ],
  },
];

function world(options: Partial<FixtureServerOptions>) {
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now: createClock(new Date(at('14:05')), Date.now()),
    setTimer: () => {},
    assistant: true,
    ...options,
  });
  /** `optional`: a thing the demo has no such page for answers 404, as a Whombat does. */
  return async <T>(ep: AnyEndpoint, path: string, optional = false): Promise<T | null> => {
    const res = await server.fetch(`${FIXTURE_ORIGIN}/api/v1${path}`);
    if (optional && res.status === 404) return null;
    expect(res.status, `${ep.id} ${path}`).toBeLessThan(300);
    const parsed = ep.response.safeParse(await res.json());
    if (!parsed.success) throw new Error(`${ep.id} ${path}: ${parsed.error.message}`);
    return parsed.data as T;
  };
}

describe('the demo world’s answers', () => {
  it.each(WORLDS)('$name: every read, thing, server and thread', async ({ options, reads }) => {
    const read = world(options);
    for (const [ep, path] of reads) await read(ep, path);
    const home = await read<{ things: { id: string; kind: string }[] }>(api.home.overview, `${B}/home`);
    let answered = 0;
    for (const { id, kind } of home?.things ?? []) {
      const thing = encodeURIComponent(id);
      // A server's page is the hosts service's own (below).
      if (kind !== 'server') await read(api.things.page, `${B}/things/${thing}`);
      if (await read(api.things.watch, `${B}/things/${thing}/watch`, true)) answered++;
      if (await read(api.things.history, `${B}/things/${thing}/history?days=30`, true)) answered++;
    }
    // The pages a thing may go without are there for most things, so this read them too.
    expect(answered).toBeGreaterThan(home?.things.length ?? 0);
    const fleet = await read<{ servers: { id: string }[] }>(api.hosts.fleet, `${B}/hosts/fleet`);
    for (const { id } of fleet?.servers ?? []) {
      await read(api.hosts.getServer, `${B}/hosts/servers/${id}`);
      await read(api.hosts.serverSettings, `${B}/hosts/servers/${id}/settings`);
    }
    if (options.chat === false) return;
    const chats = await read<{ chats: { id: string }[] }>(api.chats.list, `${B}/chats`);
    for (const { id } of chats?.chats ?? [])
      await read(api.messages.list, `${B}/conversations/${id}/messages`);
    for (const state of ['open', 'settled']) {
      const page = await read<{ threads: { rootId: string }[] }>(
        api.chats.threads,
        `${B}/chats/threads?state=${state}&limit=100`,
      );
      for (const { rootId } of page?.threads ?? []) {
        await read(api.messages.thread, `${B}/messages/${rootId}/thread`);
        await read(api.chats.runtime, `${B}/chats/runtime?thread=${rootId}`);
      }
    }
  });
});
