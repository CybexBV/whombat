import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { dusty, GRANTS } from '../__fixtures__/world.js';
import { decide } from '../keys/engine.js';
import {
  ALL_ENDPOINTS,
  API_ENDPOINTS,
  api,
  buildPath,
  endpointUrl,
  inputJsonSchema,
  MCP_TOOLS,
  matchPath,
  mcpRequiredKey,
  parseTopic,
  runnerApi,
  topics,
  toQueryString,
} from './index.js';

describe('endpoint registry', () => {
  it('has unique ids and unique method + path', () => {
    const ids = ALL_ENDPOINTS.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const routes = ALL_ENDPOINTS.map((e) => `${e.method} ${e.base}${e.path}`);
    expect(new Set(routes).size).toBe(routes.length);
    expect(API_ENDPOINTS.length).toBeGreaterThan(70);
  });

  it('declares every path param in the params schema, and nothing else', () => {
    for (const ep of ALL_ENDPOINTS) {
      const names = [...ep.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]);
      const shape = (ep.params as z.ZodObject).shape;
      expect(Object.keys(shape).sort(), ep.id).toEqual([...names].sort());
    }
  });

  it('builds and matches URLs', () => {
    expect(buildPath(api.runs.get.path, { burrow: 'burrow-hq', number: 1907 })).toBe(
      '/burrows/burrow-hq/runs/1907',
    );
    expect(() => buildPath(api.runs.get.path, { burrow: 'burrow-hq' })).toThrow(/number/);
    expect(
      endpointUrl(api.audit.list, { burrow: 'burrow-hq' }, { actor: 'agents', kind: 'code', who: 'dusty' }),
    ).toBe('/api/v1/burrows/burrow-hq/audit?actor=agents&kind=code&who=dusty');
    expect(endpointUrl(runnerApi.claim)).toBe('/internal/runner/claim');
    expect(matchPath(api.messages.thread.path, '/burrows/burrow-hq/messages/msg_1/thread')).toEqual({
      burrow: 'burrow-hq',
      messageId: 'msg_1',
    });
    expect(matchPath(api.messages.thread.path, '/burrows/burrow-hq/messages/msg_1')).toBeNull();
    expect(toQueryString({ a: 1, b: undefined, c: ['x', 'y'], d: null })).toBe('?a=1&c=x&c=y');
    expect(toQueryString({})).toBe('');
  });
});

describe('realtime', () => {
  it('builds and parses topics', () => {
    expect(topics.run('run_1907')).toBe('run:run_1907');
    expect(parseTopic('me:prn_mara')).toEqual({ kind: 'me', id: 'prn_mara' });
    expect(parseTopic('you:prn_mara')).toBeNull();
  });
});

describe('runner protocol', () => {
  it('carries the runner’s lease on progress, complete and git credentials (optional for old runners)', () => {
    const lease = { runnerId: 'rnr_local', attempt: 2 };
    expect(runnerApi.progress.body.parse({ state: 'running', ...lease })).toMatchObject(lease);
    expect(runnerApi.progress.body.parse({ state: 'running' })).not.toHaveProperty('runnerId');
    expect(runnerApi.complete.body.parse({ outcome: 'done', ...lease })).toMatchObject(lease);
    expect(
      runnerApi.gitCredentials.body.parse({
        repo: 'whombat/billing',
        branch: 'feat/x',
        operation: 'push',
        ...lease,
      }),
    ).toMatchObject(lease);
    // A push says which commit it sends: a full sha, nothing else.
    const sha = 'a'.repeat(40);
    expect(
      runnerApi.gitCredentials.body.parse({
        repo: 'whombat/billing',
        branch: 'feat/x',
        operation: 'push',
        sha,
      }),
    ).toMatchObject({ sha });
    expect(() =>
      runnerApi.gitCredentials.body.parse({
        repo: 'whombat/billing',
        branch: 'feat/x',
        operation: 'push',
        sha: '7be20f7',
      }),
    ).toThrow();
    expect(
      runnerApi.complete.body.safeParse({ outcome: 'done', runnerId: 'rnr_local', attempt: 0 }).success,
    ).toBe(false);
    expect(runnerApi.progress.body.safeParse({ state: 'running', runnerId: 'nope' }).success).toBe(false);
    // Older runners send no cache split in their usage.
    expect(
      runnerApi.complete.body.parse({ outcome: 'done', usage: { inputTokens: 1, outputTokens: 2 } }),
    ).toEqual({ outcome: 'done', usage: { inputTokens: 1, outputTokens: 2 } });
  });
});

describe('MCP tools', () => {
  it('start_run takes no asker from the agent (the server knows who asked)', () => {
    const properties = (inputJsonSchema('start_run') as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(properties)).not.toContain('askedById');
    const parsed = MCP_TOOLS.start_run.input.parse({
      conversationId: 'cnv_billing-v2',
      title: 'Address review',
      repo: 'whombat/billing',
      branch: 'feat/invoice-pdf',
      askedById: 'prn_mara',
      steps: [{ title: 'Read', detail: '' }],
    });
    expect(parsed).not.toHaveProperty('askedById');
  });

  it('computes the key each call needs and feeds the keys engine', () => {
    expect(mcpRequiredKey('post_message', { conversationId: 'cnv_billing-v2', text: 'hi' })).toBeNull();
    expect(mcpRequiredKey('search', { query: 'x' })).toBeNull();
    const start = {
      conversationId: 'cnv_billing-v2',
      title: 'Address review',
      repo: 'whombat/billing',
      branch: 'feat/invoice-pdf',
      steps: [{ title: 'Read', detail: '' }],
    };
    const need = mcpRequiredKey('start_run', start);
    expect(need).toEqual({
      keyId: 'branch.feature.readwrite',
      scope: { branch: 'feat/invoice-pdf', repo: 'whombat/billing' },
    });
    if (!need) throw new Error('expected a key');
    expect(decide({ id: dusty.id, kind: 'agent' }, GRANTS, need.keyId, need.scope).outcome).toBe('allow');
    // Working on main directly is people only (CT-211); merging into main is the Merge key's.
    expect(mcpRequiredKey('start_run', { ...start, branch: 'main' })?.keyId).toBe('branch.main.push');

    const merge = mcpRequiredKey('merge_pull_request', { prNumber: 479 });
    expect(merge?.keyId).toBe('merge.main');
    // The agent asks before merging by default (a risk row at Ask); without that grant it can't.
    expect(
      decide({ id: dusty.id, kind: 'agent' }, GRANTS, merge?.keyId ?? 'merge', merge?.scope).outcome,
    ).toBe('ask');
    expect(decide({ id: dusty.id, kind: 'agent' }, [], merge?.keyId ?? 'merge', merge?.scope).outcome).toBe(
      'deny',
    );

    const deploy = mcpRequiredKey('perform_action', {
      conversationId: 'cnv_billing-v2',
      reason: 'staging',
      action: {
        type: 'deploy',
        params: { environment: 'staging', service: 'billing-api', ref: 'feat/invoice-pdf', sha: null },
      },
    });
    expect(deploy?.keyId).toBe('deploy.staging');
    expect(
      decide({ id: dusty.id, kind: 'agent' }, GRANTS, deploy?.keyId ?? 'deploy', deploy?.scope).outcome,
    ).toBe('ask');

    expect(
      mcpRequiredKey('review_pull_request', {
        prNumber: 482,
        decision: 'request_changes',
        body: 'Two changes.',
      })?.keyId,
    ).toBe('pr.request_changes');
    expect(
      mcpRequiredKey('canvas_edit', { canvas: 'x', edits: [{ op: 'append', markdown: 'x' }] })?.keyId,
    ).toBe('canvas.write');
    expect(() => mcpRequiredKey('start_run', { branch: 'x' })).toThrow();
  });
});
