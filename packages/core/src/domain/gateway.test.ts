import { describe, expect, it } from 'vitest';
import { api, runnerApi } from '../contracts/index.js';
import { DispatchContext, GatewayDispatchContext } from '../contracts/runner.js';
import {
  type CatalogEntry,
  catalogEntry,
  catalogSignIn,
  defaultConnectionLabel,
  fieldsFor,
  gatewayKindOf,
  handleFor,
  hasRequestTool,
  isAgentConnection,
  isGatewayConnection,
  probeMatches,
  resolveBaseUrl,
  resolveTokenUrl,
} from './connections-catalog.js';
import {
  aiGatewayFor,
  aiGatewayOn,
  aiGatewayProviders,
  aiGatewayRelayPath,
  aiGatewayRelayRoute,
  GATEWAY_ACCOUNTS_MAX,
  GatewayAccountUsage,
  GatewayPool,
  gatewayClientId,
  gatewayClientLabel,
  sortGatewayAccounts,
} from './gateway.js';

const entry = (id: string): CatalogEntry => {
  const e = catalogEntry(id);
  if (!e) throw new Error(`no entry ${id}`);
  return e;
};

const T = '2026-10-10T14:00:00.000Z';

const gateway = {
  connectionId: 'con_fusebox',
  name: 'Fusebox',
  kind: 'fusebox' as const,
  claude: true,
  codex: false,
};

const account = (over: Partial<GatewayAccountUsage> = {}): GatewayAccountUsage => ({
  key: 'acc_3f9a',
  label: 'work@example.com',
  provider: 'claude',
  plan: 'max',
  status: 'ok',
  until: null,
  windows: [{ kind: 'five_hour', label: '5-hour', usedPct: 42, resetsAt: T, status: 'ok' }],
  ...over,
});

describe('the AI gateway connections (0.76, CT-332, AIG-01, AIG-02, AIG-04, AIG-18)', () => {
  it('adds the gateway use and two shared developer entries without tools or request', () => {
    for (const id of ['fusebox', 'ai_gateway']) {
      expect(entry(id), id).toMatchObject({
        category: 'developer',
        use: 'gateway',
        transport: 'rest',
        baseUrl: '{url}',
        tools: [],
        request: null,
        sensitive: [],
      });
      expect(
        entry(id).signIn.map((m) => m.kind),
        id,
      ).toEqual(['token']);
      expect(
        fieldsFor(entry(id), 'token').map((f) => f.id),
        id,
      ).toEqual(['url', 'fingerprint']);
    }
  });

  it('names ChatGPT, not Codex, in everything people and agents read about them (CT-1452)', () => {
    for (const id of ['fusebox', 'ai_gateway'] as const) {
      const e = entry(id);
      const token = catalogSignIn(e, 'token');
      const words = [
        e.description,
        e.tagline ?? '',
        e.guide,
        token?.kind === 'token' ? token.secretHelp : '',
        ...e.fields.map((f) => f.help),
      ];
      expect(`${e.description} ${e.guide}`, id).toContain('ChatGPT');
      for (const text of words) expect(text, id).not.toMatch(/codex/i);
    }
    // A ChatGPT turn calls the gateway as an OpenAI-compatible Responses API under /v1.
    expect(entry('ai_gateway').fields[0]?.help).toContain('/v1');
  });

  it('connects Fusebox with its address and management key, checked by listing its accounts', () => {
    const e = entry('fusebox');
    const token = catalogSignIn(e, 'token');
    if (token?.kind !== 'token') throw new Error('token');
    expect(token.auth).toEqual({ type: 'bearer' });
    expect(e.check).toEqual({
      kind: 'request',
      method: 'GET',
      path: '/api/accounts',
      headers: {},
      okStatus: [200],
    });
    expect(resolveTokenUrl(e, { url: 'https://10.100.0.235:8317/' })).toBe('https://10.100.0.235:8317');
    expect(resolveBaseUrl(e, { url: 'https://10.100.0.235:8317/' })).toBe('https://10.100.0.235:8317');
    expect(e.handle).toBe('fusebox');
    expect(handleFor('fusebox', ['fusebox'])).toBe('fusebox-2');
  });

  it('finds Fusebox on port 8317 by its page title (AIG-18)', () => {
    const discovery = entry('fusebox').discovery;
    expect(discovery?.targets).toEqual([
      { port: 8317, scheme: 'https' },
      { port: 8317, scheme: 'http' },
    ]);
    const probe = discovery?.probes[0];
    if (!probe) throw new Error('probe');
    expect(probe).toMatchObject({ method: 'GET', path: '/' });
    const page = (body: string) => ({ status: 200, headers: {}, body });
    expect(probeMatches(probe, page('<html><head><title>Fusebox</title></head></html>'))).toBe(true);
    expect(probeMatches(probe, page('<title>Grafana</title>'))).toBe(false);
  });

  it('connects another gateway with its address and a key, checked by listing its models (AIG-04)', () => {
    const e = entry('ai_gateway');
    const token = catalogSignIn(e, 'token');
    if (token?.kind !== 'token') throw new Error('token');
    expect(token.auth).toEqual({ type: 'bearer' });
    expect(e.check).toMatchObject({ kind: 'request', method: 'GET', path: '/v1/models', okStatus: [200] });
    expect(e.handle).toBe('gateway');
    expect(e.discovery).toBeNull();
    expect(e.tokenUrl).toBeNull();
  });

  it('is never an agent’s connection and tells itself apart', () => {
    for (const id of ['fusebox', 'ai_gateway']) {
      expect(isAgentConnection(id), id).toBe(false);
      expect(isGatewayConnection(id), id).toBe(true);
      expect(isGatewayConnection(entry(id)), id).toBe(true);
      expect(hasRequestTool(entry(id), 'token'), id).toBe(false);
    }
    expect(gatewayKindOf('fusebox')).toBe('fusebox');
    expect(gatewayKindOf(entry('ai_gateway'))).toBe('ai_gateway');
    for (const id of ['tracker', 'custom_api', 'homeassistant', 'newer_service']) {
      expect(isGatewayConnection(id), id).toBe(false);
      expect(gatewayKindOf(id), id).toBeNull();
    }
  });

  it('is named after the entry, without the host, since its name goes into sentences', () => {
    expect(defaultConnectionLabel(entry('fusebox'), { url: 'https://10.100.0.235:8317' })).toBe('Fusebox');
    expect(defaultConnectionLabel(entry('ai_gateway'), { url: 'https://llm.example.com' })).toBe(
      'AI gateway',
    );
    expect(defaultConnectionLabel(entry('tracker'), { url: 'https://dev.tracker.example' })).toBe(
      'Report tracker · dev.tracker.example',
    );
  });

  it('names Whombat’s client in Fusebox after the burrow (AIG-02)', () => {
    expect(gatewayClientId('lumio')).toBe('whombat-lumio');
    expect(gatewayClientId('a'.repeat(63))).toBe(`whombat-${'a'.repeat(32)}`);
    expect(gatewayClientId(`${'a'.repeat(31)}-b`)).toBe(`whombat-${'a'.repeat(31)}`);
    expect(gatewayClientId('Burrow HQ')).toBe('whombat-burrow-hq');
    expect(gatewayClientLabel('Lumio BV')).toBe('Whombat · Lumio BV');
  });
});

describe('the burrow’s switches (AIG-05, AIG-16, AIG-17)', () => {
  it('routes a provider only while its switch is on', () => {
    const b = { aiGateway: gateway };
    expect(aiGatewayFor(b, 'claude')).toEqual(gateway);
    expect(aiGatewayFor(b, 'codex')).toBeNull();
    expect(aiGatewayFor(b, 'local')).toBeNull();
    expect(aiGatewayFor({ aiGateway: { ...gateway, codex: true } }, 'codex')?.name).toBe('Fusebox');
    expect(aiGatewayFor({ aiGateway: null }, 'claude')).toBeNull();
    expect(aiGatewayFor({}, 'claude')).toBeNull();
    expect(aiGatewayFor(null, 'claude')).toBeNull();
    expect(aiGatewayProviders({ claude: true, codex: true })).toEqual(['claude', 'codex']);
    expect(aiGatewayProviders({ claude: false, codex: true })).toEqual(['codex']);
    expect(aiGatewayProviders(null)).toEqual([]);
    expect(aiGatewayOn({ claude: false, codex: false })).toBe(false);
    expect(aiGatewayOn(gateway)).toBe(true);
  });

  it('switches with burrows.setAiGateway: one switch or both, nothing else', () => {
    const ep = api.burrows.setAiGateway;
    expect(ep.body.parse({ claude: true })).toEqual({ claude: true });
    expect(ep.body.parse({ claude: false, codex: true })).toEqual({ claude: false, codex: true });
    expect(ep.body.safeParse({}).success).toBe(false);
    expect(ep.body.safeParse({ claude: true, connectionId: 'con_x' }).success).toBe(false);
    expect(ep.body.safeParse({ claude: 'yes' }).success).toBe(false);
  });

  it('tells the runner with every heartbeat, absent from older servers', () => {
    const res = runnerApi.heartbeat.response;
    expect(res.parse({ cancel: [] }).gateway).toBeUndefined();
    expect(res.parse({ cancel: [], gateway: { claude: true, codex: false } }).gateway).toEqual({
      claude: true,
      codex: false,
    });
    expect(res.safeParse({ cancel: [], gateway: { claude: true } }).success).toBe(false);
  });

  it('gives a gateway turn its route at claim', () => {
    const ctx = { v: 1, provider: 'codex', connectionId: 'con_fusebox', name: 'Fusebox', kind: 'fusebox' };
    expect(GatewayDispatchContext.parse(ctx)).toEqual(ctx);
    expect(GatewayDispatchContext.safeParse({ ...ctx, provider: 'local' }).success).toBe(false);
    expect(GatewayDispatchContext.safeParse({ ...ctx, v: 2 }).success).toBe(false);
    const field = DispatchContext.shape.gateway;
    expect(field.safeParse(undefined).success).toBe(false);
    expect(field.parse(null)).toBeNull();
    expect(field.parse(ctx)).toEqual(ctx);
  });
});

describe('the relay’s paths (AIG-08, AIG-09)', () => {
  it('forwards only the providers’ own endpoints and answers Claude Code’s ping itself', () => {
    expect(aiGatewayRelayPath('claude')).toBe('/ai-gateway/claude');
    expect(aiGatewayRelayPath('codex')).toBe('/ai-gateway/codex');
    expect(aiGatewayRelayRoute('claude', 'v1/messages')).toBe('forward');
    expect(aiGatewayRelayRoute('claude', '/v1/messages?beta=true')).toBe('forward');
    expect(aiGatewayRelayRoute('claude', 'v1/messages/count_tokens')).toBe('forward');
    expect(aiGatewayRelayRoute('claude', 'v1/responses')).toBe('refuse');
    expect(aiGatewayRelayRoute('codex', 'v1/responses/compact')).toBe('forward');
    expect(aiGatewayRelayRoute('codex', 'v1/models')).toBe('forward');
    expect(aiGatewayRelayRoute('codex', 'api/config/settings')).toBe('refuse');
    expect(aiGatewayRelayRoute('claude', '../api/accounts')).toBe('refuse');
    expect(aiGatewayRelayRoute('claude', 'api/hello')).toBe('hello');
    expect(aiGatewayRelayRoute('claude', 'v1/api/hello')).toBe('hello');
  });
});

describe('the pool’s usage (AIG-11, AIG-13)', () => {
  const pool = {
    connectionId: 'con_fusebox',
    name: 'Fusebox',
    kind: 'fusebox',
    claude: true,
    codex: false,
    reachable: true,
    observedAt: T,
    error: null,
    accounts: [
      account({ key: 'acc_2', label: 'ChatGPT account 1', provider: 'codex', plan: 'plus' }),
      account({ status: 'used_up', until: '2026-10-12T07:00:00.000Z' }),
    ],
  };

  it('lists a Fusebox’s accounts, Claude first, within its limits', () => {
    const parsed = GatewayPool.parse(pool);
    expect(parsed.accounts[1]?.windows[0]?.kind).toBe('five_hour');
    expect(sortGatewayAccounts(parsed.accounts).map((a) => a.provider)).toEqual(['claude', 'codex']);
    const many = Array.from({ length: GATEWAY_ACCOUNTS_MAX + 1 }, () => account());
    expect(GatewayPool.safeParse({ ...pool, accounts: many }).success).toBe(false);
    const windows = Array.from({ length: 9 }, () => account().windows[0]);
    expect(GatewayAccountUsage.safeParse(account({ windows: windows as never })).success).toBe(false);
  });
});
