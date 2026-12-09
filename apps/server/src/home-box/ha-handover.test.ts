/**
 * Unit tests for Home API 2.4 Home Assistant candidates and token hand-over (`ha.candidates`, `ha.handOver`;
 * docs/decisions/home.md HOM-123, HOM-124, HOM-126).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HA_TOKEN_NAME_PREFIX,
  HaCandidates,
  HaHandOver,
  HOME_API,
  type PeerIdString,
} from '@whombat/home-api/v2';
import { fingerprint, generateIdentity } from '@whombat/secure-channel';
import { afterEach, describe, expect, it } from 'vitest';
import { HA_TOKEN_ICON } from '../connections/provision/homeassistant';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import type { SessionPrincipal } from '../managed/trust';
import { RealtimeBus } from '../realtime/bus';
import type { Services } from '../services';
import type { HaCommands, HaResult } from '../things/kinds/ha-socket';
import { ReadProblem } from '../things/kinds/read';
import { type HaHandoverOptions, handOverHomeAssistant, listHaCandidates, publicHaUrl } from './ha-handover';
import { HomeBoxService } from './service';
import { saveHomeLinkFile } from './store';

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

function makeFakeDb(rows: CatalogConnectionRow[]) {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async (n: number) => rows.filter((r) => r.catalogId === 'homeassistant').slice(0, n),
          }),
          limit: async () => rows.slice(0, 1),
        }),
      }),
    }),
  };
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

function makeServices(rows: CatalogConnectionRow[], whombatHome: string) {
  const bus = new RealtimeBus();
  const logs: Array<{ level: string; args: unknown[] }> = [];
  const db = {
    select: () => ({
      from: () => ({
        where: (cond: unknown) => {
          const allHa = rows.filter((r) => r.catalogId === 'homeassistant');
          return {
            orderBy: () => ({
              limit: async (n: number) => allHa.slice(0, n),
            }),
            limit: async () => {
              const wanted = extractEqValue(cond);
              if (wanted) {
                const match = rows.find((r) => r.id === wanted);
                return match ? [match] : [];
              }
              return rows.slice(0, 1);
            },
          };
        },
      }),
    }),
  };
  const services = {
    config: { WHOMBAT_HOME: whombatHome },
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
    protocolMinor: 125,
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
    protocolMinor: 125,
  } as unknown as SessionPrincipal;
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wb-ha-handover-unit-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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

describe('listHaCandidates', () => {
  it('tests every Home Assistant connection live and reports works, not_admin, no_knx, refused and unreachable', async () => {
    const dir = tempDir();
    const rows = [
      makeRow({ id: 'con_works', label: 'Main House', baseUrl: 'http://10.100.20.10:8123' }),
      makeRow({ id: 'con_not_admin', label: 'Guest', baseUrl: 'http://10.100.20.11:8123' }),
      makeRow({ id: 'con_no_knx', label: 'Cabin', baseUrl: 'http://10.100.20.12:8123' }),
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
    const { services } = makeServices(rows, dir);
    const sockets: Array<{ id: string; closed: boolean }> = [];

    const options: HaHandoverOptions = {
      openSocket: async (_s, row) => {
        if (row.id === 'con_refused') throw new ReadProblem('Home Assistant refused.', true);
        if (row.id === 'con_offline') throw new Error('ECONNREFUSED');
        const sock = makeFakeSocket(
          row.id === 'con_works'
            ? {
                get_config: () => ({ success: true, result: { version: '2026.12.1', uuid: HA_ID } }),
                'auth/current_user': () => ({ success: true, result: { id: 'u1', is_admin: true } }),
                'config_entries/get': () => ({
                  success: true,
                  result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
                }),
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
                    { entity_id: 'automation.motion' },
                    { entity_id: 'scene.evening' },
                    { entity_id: 'light.kitchen' },
                  ],
                }),
              }
            : row.id === 'con_not_admin'
              ? {
                  get_config: () => ({ success: true, result: { version: '2026.12.1' } }),
                  'auth/current_user': () => ({ success: true, result: { id: 'u2', is_admin: false } }),
                  'config_entries/get': () => ({ success: false, code: 'unauthorized', message: 'admin' }),
                }
              : {
                  get_config: () => ({ success: true, result: { version: '2026.12.0b3' } }),
                  analytics: () => ({ success: true, result: { data: { uuid: HA_ID } } }),
                  'auth/current_user': () => ({ success: true, result: { id: 'u3', is_admin: true } }),
                  'config_entries/get': () => ({
                    success: true,
                    result: [{ entry_id: 'hue01', domain: 'hue', state: 'loaded' }],
                  }),
                },
        );
        sockets.push({
          id: row.id,
          get closed() {
            return sock.closed;
          },
        });
        return sock;
      },
    };

    const result = await listHaCandidates(services, options);
    expect(HaCandidates.parse(result)).toEqual(result);
    expect(result.candidates).toEqual([
      {
        connection: 'con_works',
        name: 'Main House',
        url: 'http://10.100.20.10:8123',
        ha: HA_ID,
        version: '2026.12.1',
        test: {
          state: 'works',
          checked: NOW.toISOString(),
          found: { devices: 3, rooms: 2, automations: 2, scenes: 1 },
        },
      },
      {
        connection: 'con_not_admin',
        name: 'Guest',
        url: 'http://10.100.20.11:8123',
        ha: null,
        version: '2026.12.1',
        test: { state: 'cant_use', checked: NOW.toISOString(), problem: 'not_admin' },
      },
      {
        connection: 'con_no_knx',
        name: 'Cabin',
        url: 'http://10.100.20.12:8123',
        ha: HA_ID,
        version: '2026.12.0b3',
        test: { state: 'cant_use', checked: NOW.toISOString(), problem: 'no_knx' },
      },
      {
        connection: 'con_reauth',
        name: 'Expired',
        url: 'http://10.100.20.13:8123',
        ha: null,
        version: null,
        test: { state: 'cant_use', checked: NOW.toISOString(), problem: 'refused' },
      },
      {
        connection: 'con_refused',
        name: 'Bad Token',
        url: 'http://10.100.20.14:8123',
        ha: null,
        version: null,
        test: { state: 'cant_use', checked: NOW.toISOString(), problem: 'refused' },
      },
      {
        connection: 'con_offline',
        name: 'Offline',
        url: 'http://10.100.20.15:8123',
        ha: null,
        version: null,
        test: { state: 'cant_use', checked: NOW.toISOString(), problem: 'unreachable' },
      },
    ]);
    // Every opened socket is closed after probing.
    expect(sockets.every((s) => s.closed)).toBe(true);
  });

  it('falls back to HTTP /api/states when the WebSocket lacks get_states', async () => {
    const dir = tempDir();
    const row = makeRow({ id: 'con_http_states', label: 'Legacy WS' });
    const { services } = makeServices([row], dir);
    const result = await listHaCandidates(services, {
      openSocket: async () =>
        makeFakeSocket({
          get_config: () => ({ success: true, result: { version: '2026.12.1' } }),
          'config_entries/get': () => ({
            success: true,
            result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
          }),
          'config/area_registry/list': () => ({ success: true, result: [{ area_id: 'hall' }] }),
          'config/device_registry/list': () => ({ success: true, result: [{ id: 'dev1' }] }),
        }),
      fetchStates: async () => ({
        status: 200,
        json: [{ entity_id: 'automation.a' }, { entity_id: 'scene.s' }],
      }),
    });
    expect(result.candidates[0]?.test).toEqual({
      state: 'works',
      checked: NOW.toISOString(),
      found: { devices: 1, rooms: 1, automations: 1, scenes: 1 },
    });
  });

  it('returns an empty list when no Home Assistant connections exist', async () => {
    const dir = tempDir();
    const { services } = makeServices([], dir);
    // Keep makeFakeDb exercised too.
    services.db = makeFakeDb([]) as unknown as Services['db'];
    expect(await listHaCandidates(services)).toEqual({ candidates: [] });
  });
});

describe('handOverHomeAssistant', () => {
  it('mints a fresh token suffixed past existing names, logs no secret, and closes the socket', async () => {
    const dir = tempDir();
    const row = makeRow({ id: 'con_main' });
    const { services, logs } = makeServices([row], dir);
    const mintedToken = `eyJ_fresh_handover_token_${'a'.repeat(40)}`;
    const sock = makeFakeSocket({
      get_config: () => ({ success: true, result: { version: '2026.12.1', uuid: HA_ID } }),
      'auth/current_user': () => ({ success: true, result: { id: 'u1', is_admin: true } }),
      'config_entries/get': () => ({
        success: true,
        result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
      }),
      'auth/refresh_tokens': () => ({
        success: true,
        result: [
          { type: 'long_lived_access_token', client_name: `${HA_TOKEN_NAME_PREFIX}Linden Lane` },
          { type: 'normal', client_name: `${HA_TOKEN_NAME_PREFIX}Linden Lane 2` },
        ],
      }),
      'auth/long_lived_access_token': () => ({ success: true, result: mintedToken }),
    });

    const res = await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
      openSocket: async () => sock,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(HaHandOver.parse(res.output)).toEqual({
      connection: { url: 'http://10.100.20.10:8123', token: mintedToken },
      tokenName: `${HA_TOKEN_NAME_PREFIX}Linden Lane 2`,
      ha: HA_ID,
    });
    expect(sock.closed).toBe(true);
    const mintCall = sock.calls.find((c) => c.type === 'auth/long_lived_access_token');
    expect(mintCall?.data).toEqual({
      client_name: `${HA_TOKEN_NAME_PREFIX}Linden Lane 2`,
      client_icon: HA_TOKEN_ICON,
      lifespan: 3650,
    });
    // Secret must never appear in logs.
    expect(JSON.stringify(logs)).not.toContain(mintedToken);
  });

  it('refuses with not_admin or no_knx without minting any token', async () => {
    const dir = tempDir();
    const row = makeRow({ id: 'con_main' });
    const { services } = makeServices([row], dir);

    const nonAdminSock = makeFakeSocket({
      'auth/current_user': () => ({ success: true, result: { is_admin: false } }),
      'config_entries/get': () => ({ success: false, code: 'unauthorized', message: 'admin' }),
    });
    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => nonAdminSock,
      }),
    ).toEqual({ ok: false, error: { code: 'home_assistant', problem: 'not_admin' } });
    expect(nonAdminSock.calls.some((c) => c.type === 'auth/long_lived_access_token')).toBe(false);

    const noKnxSock = makeFakeSocket({
      'auth/current_user': () => ({ success: true, result: { is_admin: true } }),
      'config_entries/get': () => ({ success: true, result: [] }),
    });
    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => noKnxSock,
      }),
    ).toEqual({ ok: false, error: { code: 'home_assistant', problem: 'no_knx' } });
    expect(noKnxSock.calls.some((c) => c.type === 'auth/long_lived_access_token')).toBe(false);
  });

  it('returns home_assistant refused when Home Assistant refuses token minting (pasted-key fallback)', async () => {
    const dir = tempDir();
    const row = makeRow({ id: 'con_main' });
    const { services } = makeServices([row], dir);
    const sock = makeFakeSocket({
      'auth/current_user': () => ({ success: true, result: { is_admin: true } }),
      'config_entries/get': () => ({
        success: true,
        result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
      }),
      'auth/refresh_tokens': () => ({ success: true, result: [] }),
      'auth/long_lived_access_token': () => ({
        success: false,
        code: 'unauthorized',
        message: 'Cannot mint long-lived token with this sign-in',
      }),
    });

    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => sock,
      }),
    ).toEqual({ ok: false, error: { code: 'home_assistant', problem: 'refused' } });
  });

  it('returns refused when all 20 token names are taken or ConnectionAuthError occurs, and not_connected when missing', async () => {
    const dir = tempDir();
    const row = makeRow({ id: 'con_main' });
    const { services } = makeServices([row], dir);

    expect(await handOverHomeAssistant(services, 'con_missing', BOX_PEER, 'Linden Lane')).toEqual({
      ok: false,
      error: { code: 'home_assistant', problem: 'not_connected' },
    });

    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => {
          throw new ConnectionAuthError('needs reauth');
        },
      }),
    ).toEqual({ ok: false, error: { code: 'home_assistant', problem: 'refused' } });

    const taken = Array.from({ length: 20 }, (_, i) => ({
      type: 'long_lived_access_token',
      client_name:
        i === 0 ? `${HA_TOKEN_NAME_PREFIX}Linden Lane` : `${HA_TOKEN_NAME_PREFIX}Linden Lane ${i + 1}`,
    }));
    const fullSock = makeFakeSocket({
      'auth/current_user': () => ({ success: true, result: { is_admin: true } }),
      'config_entries/get': () => ({
        success: true,
        result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
      }),
      'auth/refresh_tokens': () => ({ success: true, result: taken }),
    });
    expect(
      await handOverHomeAssistant(services, 'con_main', BOX_PEER, 'Linden Lane', {
        openSocket: async () => fullSock,
      }),
    ).toEqual({ ok: false, error: { code: 'home_assistant', problem: 'refused' } });
  });
});

describe('HomeBoxService.handleCall authorization and Home API versioning for ha.candidates and ha.handOver', () => {
  async function setupService(roleOnBox: 'owner' | 'admin' | 'member') {
    const dir = tempDir();
    const linksDir = join(dir, 'home-links');
    const whombatId = await generateIdentity();
    const row = makeRow({ id: 'con_main' });
    const { services } = makeServices([row], dir);

    saveHomeLinkFile(linksDir, {
      v: 1,
      box: BOX_PEER,
      fingerprint: fingerprint(BOX_PEER),
      reach: { route: 'home_network', handle: 'nhzrp4zb', address: '10.100.0.50', port: 4791 },
      whombat: whombatId.peerId,
      principal: 'prn_owner',
      link: {
        state: 'linked',
        name: 'Linden Lane',
        you: { person: 'hp_abcdefghijklmnop', name: 'Mara', role: roleOnBox },
        jobs: ['backups', 'updates', 'screens', 'agents'],
      },
      version: '0.2.0',
      api: HOME_API,
      since: NOW.toISOString(),
      seen: NOW.toISOString(),
    });

    const svc = new HomeBoxService(services, {
      linksDir,
      whombatIdentity: whombatId,
      haHandover: {
        openSocket: async () =>
          makeFakeSocket({
            get_config: () => ({ success: true, result: { version: '2026.12.1', uuid: HA_ID } }),
            'auth/current_user': () => ({ success: true, result: { is_admin: true } }),
            'config_entries/get': () => ({
              success: true,
              result: [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
            }),
            'config/area_registry/list': () => ({ success: true, result: [{ area_id: 'living' }] }),
            'config/device_registry/list': () => ({ success: true, result: [{ id: 'd1' }] }),
            get_states: () => ({ success: true, result: [] }),
            'auth/refresh_tokens': () => ({ success: true, result: [] }),
            'auth/long_lived_access_token': () => ({
              success: true,
              result: `eyJ_minted_home_key_${'z'.repeat(32)}`,
            }),
          }),
      },
    });
    svc.start();
    return svc;
  }

  it('refuses Whombat members, Whombat admins, assistants and Home API 2.3 callers', async () => {
    const svc = await setupService('owner');
    try {
      const owner = makeOwnerPrincipal();
      const member = makeMemberPrincipal(false);
      const adminMember = makeMemberPrincipal(true);
      const assistant = { ...owner, assistant: { agentId: 'agt_1' } } as unknown as SessionPrincipal;

      for (const caller of [member, adminMember, assistant]) {
        expect(
          await svc.handleCall(caller, { api: HOME_API, lang: 'en', call: 'ha.candidates', input: {} }),
        ).toEqual({ ok: false, api: HOME_API, error: { code: 'not_allowed', need: 'owner' } });
        expect(
          await svc.handleCall(caller, {
            api: HOME_API,
            lang: 'en',
            call: 'ha.handOver',
            input: { connection: 'con_main', box: BOX_PEER },
          }),
        ).toEqual({ ok: false, api: HOME_API, error: { code: 'not_allowed', need: 'owner' } });
      }

      // Below Home API 2.4 -> unknown_call.
      expect(
        await svc.handleCall(owner, {
          api: { major: 2, minor: 3 },
          lang: 'en',
          call: 'ha.candidates',
          input: {},
        }),
      ).toEqual({ ok: false, api: HOME_API, error: { code: 'unknown_call', call: 'ha.candidates' } });
      expect(
        await svc.handleCall(owner, {
          api: { major: 2, minor: 3 },
          lang: 'en',
          call: 'ha.handOver',
          input: { connection: 'con_main', box: BOX_PEER },
        }),
      ).toEqual({ ok: false, api: HOME_API, error: { code: 'unknown_call', call: 'ha.handOver' } });
    } finally {
      await svc.close();
    }
  });

  it('requires a linked Home box where the Whombat owner is owner or admin', async () => {
    const owner = makeOwnerPrincipal();

    // Unlinked box -> not_linked.
    const otherBoxPeer = (await generateIdentity()).peerId as PeerIdString;
    const svcOwner = await setupService('owner');
    try {
      expect(
        await svcOwner.handleCall(owner, {
          api: HOME_API,
          lang: 'en',
          call: 'ha.handOver',
          input: { connection: 'con_main', box: otherBoxPeer },
        }),
      ).toEqual({ ok: false, api: HOME_API, error: { code: 'not_linked' } });
    } finally {
      await svcOwner.close();
    }

    // Linked box where owner is only a member -> not_allowed (need: admin).
    const svcMemberOnHome = await setupService('member');
    try {
      expect(
        await svcMemberOnHome.handleCall(owner, {
          api: HOME_API,
          lang: 'en',
          call: 'ha.handOver',
          input: { connection: 'con_main', box: BOX_PEER },
        }),
      ).toEqual({ ok: false, api: HOME_API, error: { code: 'not_allowed', need: 'admin' } });
    } finally {
      await svcMemberOnHome.close();
    }

    // Linked box where owner is admin -> succeeds.
    const svcAdminOnHome = await setupService('admin');
    try {
      const res = await svcAdminOnHome.handleCall(owner, {
        api: HOME_API,
        lang: 'en',
        call: 'ha.handOver',
        input: { connection: 'con_main', box: BOX_PEER },
      });
      expect(res.ok).toBe(true);
    } finally {
      await svcAdminOnHome.close();
    }
  });
});
