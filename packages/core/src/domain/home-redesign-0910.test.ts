/** Contracts 0.91.0, the Home redesign (CT-400…CT-409; Whombat home-redesign.md HR-01…HR-24). */
import { describe, expect, it } from 'vitest';
import {
  CHANGE_MCP_TOOLS,
  ConnectionCallInput,
  MCP_POSTING_TOOLS,
  MCP_TOOLS,
  ReportChangeInput,
} from '../contracts/index.js';
import {
  CATALOG,
  type CatalogEntry,
  callAccess,
  catalogEntry,
  defaultConnectionLabel,
  graphqlReadsOnly,
  isReadRequest,
  isSensitiveCall,
  REQUEST_TOOL_NAME,
  requestAllowed,
} from './connections-catalog.js';
import { DispatchTrigger, SummaryTrigger, summaryTrigger } from './dispatch.js';
import { DispatchSummary } from './work.js';

const entry = (id: string): CatalogEntry => {
  const e = catalogEntry(id);
  if (!e) throw new Error(`no entry ${id}`);
  return e;
};
const request = (id: string, method: string, path: string, body?: unknown) =>
  callAccess(entry(id), REQUEST_TOOL_NAME, { method, path, ...(body === undefined ? {} : { body }) });

const T = '2026-10-18T14:15:00.000Z';

describe('reads through a POST stay reads (CT-400, HR-01)', () => {
  it('reads Home Assistant’s templates, its configuration check and its get_ services', () => {
    const ha = entry('homeassistant');
    expect(isReadRequest(ha, 'POST', '/api/template')).toBe(true);
    expect(isReadRequest(ha, 'POST', '/api/config/core/check_config')).toBe(true);
    expect(isReadRequest(ha, 'POST', '/api/services/calendar/get_events')).toBe(true);
    expect(request('homeassistant', 'POST', '/api/template', { template: '{{ 1 }}' })).toBe('read');
    expect(request('homeassistant', 'POST', '/api/config/core/check_config')).toBe('read');
    expect(request('homeassistant', 'POST', '/api/services/weather/get_forecasts')).toBe('read');
  });

  it('keeps Home Assistant’s service calls writes', () => {
    expect(request('homeassistant', 'POST', '/api/services/light/turn_on')).toBe('write');
    expect(request('homeassistant', 'POST', '/api/services/homeassistant/restart')).toBe('write');
    expect(request('homeassistant', 'POST', '/api/template/x')).toBe('write');
    expect(request('homeassistant', 'POST', '/api/services/recorder/purge_entities')).toBe('write');
    expect(request('homeassistant', 'DELETE', '/api/template')).toBe('write');
  });

  it('still asks for a lock even through a get_ path', () => {
    const args = { method: 'POST', path: '/api/services/lock/get_state' };
    expect(isSensitiveCall(entry('homeassistant'), REQUEST_TOOL_NAME, args, { access: 'read' })).toBe(true);
  });

  it('names a method other than GET for every read path', () => {
    for (const e of CATALOG)
      for (const r of e.request?.readPaths ?? []) expect(r.method, `${e.id} ${r.path}`).not.toBe('GET');
  });
});

describe('GraphQL read paths (CT-405)', () => {
  it('tells a query from a mutation or a subscription', () => {
    expect(graphqlReadsOnly({ query: '{ docker { containers { id } } }' })).toBe(true);
    expect(graphqlReadsOnly({ query: 'query Q($n: Int) { a(n: $n) }', variables: { n: 1 } })).toBe(true);
    expect(graphqlReadsOnly('{"query":"{ me { name } }"}')).toBe(true);
    expect(graphqlReadsOnly('{ me { name } }')).toBe(true);
    expect(graphqlReadsOnly([{ query: '{ a }' }, { query: '{ b }' }])).toBe(true);
    expect(graphqlReadsOnly({ query: 'mutation { docker { restart(id: "c1") { state } } }' })).toBe(false);
    expect(graphqlReadsOnly({ query: 'subscription { logs }' })).toBe(false);
    expect(graphqlReadsOnly('{"query":"\\u006dutation { vm { stop(id: \\"v\\") } }"}')).toBe(false);
    expect(graphqlReadsOnly([{ query: '{ a }' }, { query: 'mutation { b }' }])).toBe(false);
  });

  it('takes nothing without the query’s text for a read', () => {
    expect(graphqlReadsOnly(undefined)).toBe(false);
    expect(graphqlReadsOnly({})).toBe(false);
    expect(graphqlReadsOnly({ extensions: { persistedQuery: { sha256Hash: 'abc' } } })).toBe(false);
    expect(graphqlReadsOnly({ query: '  ' })).toBe(false);
    expect(graphqlReadsOnly([])).toBe(false);
  });

  it('reads Unraid and GitLab queries, and their mutations are writes', () => {
    expect(request('unraid', 'POST', '/graphql', { query: '{ array { state } }' })).toBe('read');
    expect(request('unraid', 'POST', '/graphql', { query: 'mutation { vm { start(id: "v1") } }' })).toBe(
      'write',
    );
    expect(request('unraid', 'POST', '/graphql')).toBe('write');
    expect(request('gitlab', 'POST', '/api/graphql', { query: '{ currentUser { username } }' })).toBe('read');
    expect(
      request('gitlab', 'POST', '/api/graphql', { query: 'mutation { createIssue { issue { id } } }' }),
    ).toBe('write');
    expect(
      requestAllowed(entry('gitlab'), { url: 'https://gitlab.example.com' }, 'POST', '/api/graphql'),
    ).toBe(true);
  });

  it('leaves Cloudflare’s read-only GraphQL a read by its path', () => {
    expect(request('cloudflare', 'POST', '/client/v4/graphql')).toBe('read');
  });
});

describe('what a change does, in the agent’s words (CT-401, HR-02)', () => {
  const base = { connection: 'homeassistant', tool: 'request' };

  it('takes one trimmed line, or nothing', () => {
    expect(ConnectionCallInput.parse({ ...base, change: '  Turned off the porch light ' }).change).toBe(
      'Turned off the porch light',
    );
    expect(ConnectionCallInput.parse(base).change).toBeUndefined();
    expect(ConnectionCallInput.safeParse({ ...base, change: '  ' }).success).toBe(false);
    expect(ConnectionCallInput.safeParse({ ...base, change: 'x'.repeat(161) }).success).toBe(false);
  });
});

describe('report_change (CT-402, HR-03)', () => {
  const tool = MCP_TOOLS.report_change;

  it('is every agent’s, needs no key and posts nothing', () => {
    expect(CHANGE_MCP_TOOLS.report_change).toBe(tool);
    expect(tool.requiredKey).toBeNull();
    expect(tool.personal).toBeUndefined();
    expect(tool.readOnly).toBe(false);
    expect(MCP_POSTING_TOOLS.has('report_change')).toBe(false);
  });

  it('says when to call it', () => {
    for (const fact of ['connection_call', 'over SSH', 'never for reads', 'undo', 'undoes'])
      expect(tool.description).toContain(fact);
  });

  it('takes a title and optional detail, thing, private undo and the change it reverses', () => {
    const full = ReportChangeInput.parse({
      title: ' Removed 14 old Zonneplan entities ',
      detail: 'Home Assistant restarted.',
      thing: 'server:pve-02',
      undo: 'Backup in /root/ha-backup-1405.tar',
      undoes: 'chg_abc',
    });
    expect(full.title).toBe('Removed 14 old Zonneplan entities');
    expect(ReportChangeInput.safeParse({ title: 'x', thing: 'homeassistant' }).success).toBe(true);
    expect(ReportChangeInput.safeParse({ title: '' }).success).toBe(false);
    expect(ReportChangeInput.safeParse({ title: 'x'.repeat(161) }).success).toBe(false);
    expect(ReportChangeInput.safeParse({ title: 'x', detail: 'x'.repeat(301) }).success).toBe(false);
    expect(ReportChangeInput.safeParse({ title: 'x', thing: 'x'.repeat(221) }).success).toBe(false);
    expect(ReportChangeInput.safeParse({ title: 'x', undo: 'x'.repeat(1001) }).success).toBe(false);
    expect(ReportChangeInput.safeParse({ title: 'x', undoes: 'con_abc' }).success).toBe(false);
  });
});

describe('Undo asks the agent (CT-406, HR-03)', () => {
  it('wakes the agent with undo_requested, which clients read as mention', () => {
    expect(DispatchTrigger.options).toContain('undo_requested');
    expect(SummaryTrigger.options).not.toContain('undo_requested');
    expect(summaryTrigger('undo_requested')).toBe('mention');
    expect(summaryTrigger('mention')).toBe('mention');
    const summary = {
      id: 'dsp_1',
      agentId: 'prn_dusty',
      conversationId: 'cnv_1',
      threadRootId: null,
      state: 'queued',
      runId: null,
      createdAt: T,
      claimedAt: null,
      heartbeatAt: null,
      finishedAt: null,
      reason: null,
    };
    expect(DispatchSummary.safeParse({ ...summary, trigger: summaryTrigger('undo_requested') }).success).toBe(
      true,
    );
    expect(DispatchSummary.safeParse({ ...summary, trigger: 'undo_requested' }).success).toBe(false);
  });
});

describe('names without addresses (CT-408, HR-07)', () => {
  it('names the only connection of a service after the service', () => {
    const ha = entry('homeassistant');
    const fields = { url: 'http://10.100.0.5:8123' };
    expect(defaultConnectionLabel(ha, fields, { onlyOne: true })).toBe('Home Assistant');
    expect(defaultConnectionLabel(ha, fields)).toBe('Home Assistant · 10.100.0.5:8123');
  });
});
