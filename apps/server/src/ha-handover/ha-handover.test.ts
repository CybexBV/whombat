/**
 * The move from Home Assistant through the person's own Whombats (docs/decisions/home.md): each Home Assistant
 * connection tested live, a token made for the Home box named after its home, and only the Whombat's owner asks.
 */
import {
  HA_TOKEN_NAME_PREFIX,
  HaCandidates,
  HaHandOver,
  HOME_API,
  type PeerIdString,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HA_TOKEN_ICON } from '../connections/provision/homeassistant';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import { principals } from '../db/schema/index';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import type { HaCommands, HaResult } from '../things/kinds/ha-socket';
import { ReadProblem } from '../things/kinds/read';
import { type HaHandoverOptions, handOverHomeAssistant, listHaCandidates, publicHaUrl } from './ha-handover';
import { answerHaHandOver } from './ops';

const NOW = new Date('2026-12-09T18:00:00.000Z');
const HA_ID = '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7';
const BOX_PEER = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL' as PeerIdString;

function makeRow(over: Partial<CatalogConnectionRow> = {}): CatalogConnectionRow {
  return {
    id: 'con_ha_main',
    catalogId: 'homeassistant',
    burrowId: 'bur_test',
    connectedById: 'prn_owner',
    label: 'Linden Home Assistant',
    handle: 'homeassistant',
    transport: 'mcp',
    signIn: 'token',
    baseUrl: 'http://10.100.20.10:8123',
    fields: { url: 'http://10.100.20.10:8123' },
    auth: { type: 'bearer' },
    secretEnc: null,
    clientSecretEnc: null,
    rememberedEnc: null,
    refreshTokenEnc: null,
    accessTokenEnc: null,
    accessExpiresAt: null,
    clientId: null,
    issuer: null,
    resource: null,
    scopes: [],
    scopesWanted: [],
    credentialVersion: 1,
    externalName: null,
    status: 'active',
    reauthReason: null,
    checks: [],
    checkedAt: null,
    toolCount: 0,
    access: 'manage',
    toolsSyncedAt: null,
    repairNotifiedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastUsedAt: null,
    lastWorkedAt: null,
    glance: null,
    glanceAt: null,
    protection: null,
    hubCheckId: null,
    hubCheckChangedAt: null,
    runsOn: null,
    logo: null,
    page: null,
    ...over,
  } as CatalogConnectionRow;
}

function extractEqValue(cond: unknown): string | null {
  if (!cond || typeof cond !== 'object') return null;
  const rec = cond as Record<string, unknown>;
  if ('value' in rec && typeof rec.value === 'string') return rec.value;
  if (Array.isArray(rec.queryChunks)) {
    for (const chunk of rec.queryChunks) {
      const found = extractEqValue(chunk);
      if (found) return found;
    }
  }
  return null;
}

function extractColumnStrings(cond: unknown, columnName: string): string[] | null {
  const values: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    const enc = rec.encoder as { name?: unknown } | undefined;
    if (enc?.name === columnName && typeof rec.value === 'string') {
      values.push(rec.value);
      return;
    }
    if (Array.isArray(rec.queryChunks)) walk(rec.queryChunks);
  };
  walk(cond);
  return values.length ? values : null;
}

function makeServices(rows: CatalogConnectionRow[], ownerBurrows: string[] = ['bur_test']) {
  const bus = new RealtimeBus();
  const logs: Array<{ level: string; args: unknown[] }> = [];
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: (cond: unknown) => {
          if (table === principals) {
            return Promise.resolve(ownerBurrows.map((burrowId) => ({ burrowId })));
          }
          const allowedBurrows = extractColumnStrings(cond, 'burrow_id');
          const scoped = allowedBurrows ? rows.filter((r) => allowedBurrows.includes(r.burrowId)) : rows;
          const allHa = scoped.filter((r) => r.catalogId === 'homeassistant');
          return {
            orderBy: () => ({
              limit: async (n: number) => allHa.slice(0, n),
            }),
            limit: async () => {
              const wanted = extractColumnStrings(cond, 'id')?.[0] ?? extractEqValue(cond);
              if (wanted) {
                const match = scoped.find((r) => r.id === wanted);
                return match ? [match] : [];
              }
              return scoped.slice(0, 1);
            },
          };
        },
      }),
    }),
  };
  const services = {
    db,
    bus,
    clock: () => NOW,
    log: {
      info: (...args: unknown[]) => logs.push({ level: 'info', args }),
      warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
      error: (...args: unknown[]) => logs.push({ level: 'error', args }),
      debug: (...args: unknown[]) => logs.push({ level: 'debug', args }),
    },
  } as unknown as Services;
  return { services, logs };
}

function makeFakeSocket(
  handlers: Record<string, (data?: Record<string, unknown>) => HaResult>,
  haVersion: string | null = '2026.12.1',
): HaCommands & { closed: boolean; calls: Array<{ type: string; data?: Record<string, unknown> }> } {
  const calls: Array<{ type: string; data?: Record<string, unknown> }> = [];
  let closed = false;
  return {
    haVersion,
    get closed() {
      return closed;
    },
    calls,
    async call(type, data) {
      calls.push({ type, data });
      const fn = handlers[type];
      if (!fn) return { success: false, code: 'unknown_command', message: 'unknown' };
      return fn(data);
    },
    async collect() {
      return { result: { success: false, code: 'unknown_command', message: '' }, events: [] };
    },
    close() {
      closed = true;
    },
  };
}

function makeOwnerPrincipal(): SessionPrincipal {
  return {
    peerId: '12D3KooWOwnerPeer00000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_owner', accountId: 'acc_owner', revokedAt: null },
    account: { id: 'acc_owner', name: 'Mara' },
    protocolMinor: 129,
  } as unknown as SessionPrincipal;
}

function makeMemberPrincipal(admin = false): SessionPrincipal {
  return {
    peerId: '12D3KooWMemberPeer0000000000000000000000000000000000',
    publicKey: new Uint8Array(32),
    endpoint: { id: 'end_member', accountId: 'acc_member', revokedAt: null },
    account: { id: 'acc_member', name: 'Teo' },
    member: {
      principalId: 'prn_member',
      burrowId: 'bur_test',
      access: admin ? 'admin' : 'talk',
      admin,
    },
    protocolMinor: 129,
  } as unknown as SessionPrincipal;
}

describe('publicHaUrl', () => {
  it('strips credentials, query, fragment and trailing slashes, and rejects non-http(s)', () => {
    const withCreds = new URL('http://10.100.20.10:8123/?a=1#h');
    withCreds.username = 'demo';
    withCreds.password = 'secret';
    expect(publicHaUrl(withCreds.toString())).toBe('http://10.100.20.10:8123');
    expect(publicHaUrl('https://ha.example.com///')).toBe('https://ha.example.com');
    expect(publicHaUrl('ftp://10.100.20.10:21')).toBeNull();
    expect(publicHaUrl('not-a-url')).toBeNull();
  });
});

const KNX_LOADED = () =>
  ({ success: true, result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }] }) as const;

/** A Home Assistant that answers an administrator, with or without its KNX integration. */
function adminSocket(knx: boolean, extra: Record<string, (data?: Record<string, unknown>) => HaResult> = {}) {
  return makeFakeSocket({
    get_config: () => ({ success: true, result: { version: '2026.12.1', uuid: HA_ID } }),
    'auth/current_user': () => ({ success: true, result: { id: 'u1', is_admin: true } }),
    'config_entries/get': knx
      ? KNX_LOADED
      : () => ({ success: true, result: [{ entry_id: 'h', domain: 'hue', state: 'loaded' }] }),
    'config/area_registry/list': () => ({
      success: true,
      result: [{ area_id: 'kitchen' }, { area_id: 'living' }],
    }),
    'config/device_registry/list': () => ({
      success: true,
      result: [{ id: 'd1' }, { id: 'd2' }, { id: 'd3' }],
    }),
    get_states: () => ({
      success: true,
      result: [
        { entity_id: 'automation.blinds' },
        { entity_id: 'scene.evening' },
        { entity_id: 'light.kitchen' },
      ],
    }),
    ...extra,
  });
}

describe('listHaCandidates', () => {
  it('tests every Home Assistant connection live, offering one without KNX too', async () => {
    const rows = [
      makeRow({ id: 'con_knx', label: 'Main House', baseUrl: 'http://10.100.20.10:8123' }),
      makeRow({ id: 'con_hue', label: 'Cabin', baseUrl: 'http://10.100.20.12:8123' }),
      makeRow({ id: 'con_not_admin', label: 'Guest', baseUrl: 'http://10.100.20.11:8123' }),
      makeRow({
        id: 'con_reauth',
        label: 'Expired',
        baseUrl: 'http://10.100.20.13:8123',
        status: 'needs_reauth',
      }),
      makeRow({ id: 'con_refused', label: 'Bad Token', baseUrl: 'http://10.100.20.14:8123' }),
      makeRow({ id: 'con_offline', label: 'Offline', baseUrl: 'http://10.100.20.15:8123' }),
      makeRow({ id: 'con_other_service', catalogId: 'unifi_network', label: 'UniFi' }),
    ];
    const { services } = makeServices(rows);
    const sockets: ReturnType<typeof makeFakeSocket>[] = [];
    const options: HaHandoverOptions = {
      openSocket: async (_s, row) => {
        if (row.id === 'con_refused') throw new ReadProblem('Home Assistant refused.', true);
        if (row.id === 'con_offline') throw new Error('ECONNREFUSED');
        const sock =
          row.id === 'con_not_admin'
            ? makeFakeSocket({
                'auth/current_user': () => ({ success: true, result: { id: 'u2', is_admin: false } }),
                'config_entries/get': () => ({ success: false, code: 'unauthorized', message: 'admin' }),
              })
            : adminSocket(row.id === 'con_knx');
        sockets.push(sock);
        return sock;
      },
    };

    const result = await listHaCandidates(services, options);
    expect(HaCandidates.parse(result)).toEqual(result);
    const byId = Object.fromEntries(result.candidates.map((c) => [c.connection, c.test]));
    expect(Object.keys(byId)).toEqual([
      'con_knx',
      'con_hue',
      'con_not_admin',
      'con_reauth',
      'con_refused',
      'con_offline',
    ]);
    expect(byId.con_knx).toMatchObject({
      state: 'works',
      found: { devices: 3, rooms: 2, automations: 1, scenes: 1, knx: true },
    });
    expect(byId.con_hue).toMatchObject({ state: 'works', found: { knx: false } });
    expect(byId.con_not_admin).toMatchObject({ state: 'cant_use', problem: 'not_admin' });
    expect(byId.con_reauth).toMatchObject({ state: 'cant_use', problem: 'refused' });
    expect(byId.con_refused).toMatchObject({ state: 'cant_use', problem: 'refused' });
    expect(byId.con_offline).toMatchObject({ state: 'cant_use', problem: 'unreachable' });
    expect(result.candidates[0]).toMatchObject({
      name: 'Main House',
      url: 'http://10.100.20.10:8123',
      ha: HA_ID,
    });
    expect(sockets.every((s) => s.closed)).toBe(true);
  });

  it('counts automations and scenes over HTTP when the WebSocket lacks get_states', async () => {
    const { services } = makeServices([makeRow({ id: 'con_http_states' })]);
    const result = await listHaCandidates(services, {
      openSocket: async () =>
        adminSocket(true, { get_states: () => ({ success: false, code: 'unknown_command', message: '' }) }),
      fetchStates: async () => ({
        status: 200,
        json: [{ entity_id: 'automation.a' }, { entity_id: 'scene.s' }],
      }),
    });
    expect(result.candidates[0]?.test).toMatchObject({
      state: 'works',
      found: { automations: 1, scenes: 1 },
    });
  });
});

describe('handOverHomeAssistant', () => {
  it('mints a token named after the home, past names taken, logs no secret, and closes the socket', async () => {
    const { services, logs } = makeServices([makeRow({ id: 'con_main' })]);
    const minted = `eyJ_fresh_handover_token_${'a'.repeat(40)}`;
    const sock = adminSocket(false, {
      'auth/refresh_tokens': () => ({
        success: true,
        result: [
          { type: 'long_lived_access_token', client_name: `${HA_TOKEN_NAME_PREFIX}Linden Lane` },
          { type: 'normal', client_name: `${HA_TOKEN_NAME_PREFIX}Linden Lane 2` },
        ],
      }),
      'auth/long_lived_access_token': () => ({ success: true, result: minted }),
    });

    const res = await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
      openSocket: async () => sock,
    });
    expect(res.ok && HaHandOver.parse(res.output)).toEqual({
      connection: { url: 'http://10.100.20.10:8123', token: minted },
      tokenName: `${HA_TOKEN_NAME_PREFIX}Linden Lane 2`,
      ha: HA_ID,
    });
    expect(sock.calls.find((c) => c.type === 'auth/long_lived_access_token')?.data).toEqual({
      client_name: `${HA_TOKEN_NAME_PREFIX}Linden Lane 2`,
      client_icon: HA_TOKEN_ICON,
      lifespan: 3650,
    });
    expect(sock.closed).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(minted);
  });

  it('mints nothing for a token that isn’t an administrator’s, a refused sign-in or a missing connection', async () => {
    const { services } = makeServices([makeRow({ id: 'con_main' })]);
    const nonAdmin = makeFakeSocket({
      'auth/current_user': () => ({ success: true, result: { is_admin: false } }),
      'config_entries/get': () => ({ success: false, code: 'unauthorized', message: 'admin' }),
    });
    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => nonAdmin,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'home_assistant', problem: 'not_admin' },
    });
    expect(nonAdmin.calls.some((c) => c.type === 'auth/long_lived_access_token')).toBe(false);
    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => {
          throw new ConnectionAuthError('needs reauth');
        },
      }),
    ).toEqual({ ok: false, error: { code: 'home_assistant', problem: 'refused' } });
    expect(await handOverHomeAssistant(services, 'con_missing', BOX_PEER, 'Linden Lane')).toEqual({
      ok: false,
      error: { code: 'home_assistant', problem: 'not_connected' },
    });
  });
});

describe('answerHaHandOver', () => {
  const ask = (call: string, input: unknown, api = HOME_API) => ({ api, lang: 'en' as const, call, input });

  it('answers the Whombat’s owner, with the home’s name the app gives', async () => {
    const { services } = makeServices([makeRow({ id: 'con_main' })]);
    const sock = adminSocket(true, {
      'auth/refresh_tokens': () => ({ success: true, result: [] }),
      'auth/long_lived_access_token': () => ({ success: true, result: `eyJ_${'b'.repeat(40)}` }),
    });
    const options: HaHandoverOptions = { openSocket: async () => sock };
    const listed = await answerHaHandOver(services, makeOwnerPrincipal(), ask('ha.candidates', {}), options);
    expect(listed.ok && HaCandidates.parse(listed.output).candidates.map((c) => c.connection)).toEqual([
      'con_main',
    ]);
    const handed = await answerHaHandOver(
      services,
      makeOwnerPrincipal(),
      ask('ha.handOver', { connection: 'con_main', box: BOX_PEER, home: 'Linden Lane' }),
      options,
    );
    expect(handed.ok && HaHandOver.parse(handed.output).tokenName).toBe(`${HA_TOKEN_NAME_PREFIX}Linden Lane`);
  });

  it('scopes candidates and hand-over to the owner’s own burrows', async () => {
    const { services } = makeServices(
      [
        makeRow({ id: 'con_mine', burrowId: 'bur_mine' }),
        makeRow({ id: 'con_other', burrowId: 'bur_other' }),
      ],
      ['bur_mine'],
    );
    const sock = adminSocket(true, {
      'auth/refresh_tokens': () => ({ success: true, result: [] }),
      'auth/long_lived_access_token': () => ({ success: true, result: `eyJ_${'c'.repeat(40)}` }),
    });
    const options: HaHandoverOptions = { openSocket: async () => sock };
    const listed = await answerHaHandOver(services, makeOwnerPrincipal(), ask('ha.candidates', {}), options);
    expect(listed.ok && HaCandidates.parse(listed.output).candidates.map((c) => c.connection)).toEqual([
      'con_mine',
    ]);
    const refused = await answerHaHandOver(
      services,
      makeOwnerPrincipal(),
      ask('ha.handOver', { connection: 'con_other', box: BOX_PEER, home: 'Linden Lane' }),
      options,
    );
    expect(refused).toEqual({
      ok: false,
      api: HOME_API,
      error: { code: 'home_assistant', problem: 'not_connected' },
    });
  });

  it('refuses members, assistants, askers below 2.4 and the calls Whombat no longer answers', async () => {
    const { services } = makeServices([]);
    const owner = makeOwnerPrincipal();
    const assistant = { ...owner, assistant: { agentId: 'agt_1' } } as unknown as SessionPrincipal;
    for (const caller of [makeMemberPrincipal(false), makeMemberPrincipal(true), assistant])
      expect(await answerHaHandOver(services, caller, ask('ha.candidates', {}))).toEqual({
        ok: false,
        api: HOME_API,
        error: { code: 'not_allowed', need: 'owner' },
      });
    expect(
      await answerHaHandOver(services, owner, ask('ha.candidates', {}, { major: 2, minor: 3 })),
    ).toMatchObject({
      ok: false,
      error: { code: 'unknown_call', call: 'ha.candidates' },
    });
    expect(await answerHaHandOver(services, owner, ask('boxes', {}))).toMatchObject({
      ok: false,
      error: { code: 'unknown_call', call: 'boxes' },
    });
  });
});
