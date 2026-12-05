/**
 * Contracts 0.55.0 (Whombat improvement review): stop a turn, deployments, thread paging, read state across devices
 * and the runner protocol's optional fields.
 */
import { describe, expect, it } from 'vitest';
import { dusty, mara } from '../__fixtures__/world.js';
import { PostableCard } from '../domain/cards.js';
import {
  DeployCard,
  Deployment,
  deployCardText,
  deployGroupKey,
  deployLine,
  normalizeDeployName,
} from '../domain/deployment.js';
import { DEPLOYS_SECTION, linkPath } from '../domain/links.js';
import { canStopTurn, WorkAction } from '../domain/work.js';
import { newId } from '../ids.js';
import {
  DeployEnvironmentsResponse,
  DispatchContext,
  deployEnvironmentsFrom,
  MCP_POSTING_TOOLS,
  MCP_TOOLS,
  NOTIFICATION_READ_IDS_MAX,
  ProgressBody,
  pageThreadReplies,
  REALTIME_EVENT_TOPICS,
  RealtimeEvent,
  RecordDeployInput,
  TURN_INJECT_MAX,
} from './index.js';

const T = '2026-10-07T10:00:00.000Z';
const SHA = '3f9c2a17b0e4d2c1a9f8e7d6c5b4a3f2e1d0c9b8';

const deployment = (over: Record<string, unknown> = {}) =>
  Deployment.parse({
    id: 'dpl_api00000001',
    environment: 'production',
    service: 'api',
    status: 'succeeded',
    how: 'github_actions',
    summary: 'Invoice PDFs render server-side now.',
    byId: dusty.id,
    createdAt: T,
    ...over,
  });

describe('stop a turn (CT-295)', () => {
  it('offers Stop to the person, never to the agent or on a run’s turn', () => {
    expect(WorkAction.options).toContain('stop_turn');
    const live = { state: 'running' as const, runId: null };
    expect(canStopTurn(live, mara)).toBe(true);
    expect(canStopTurn(live, dusty)).toBe(false);
    expect(canStopTurn(live, undefined)).toBe(false);
    expect(canStopTurn({ state: 'queued', runId: null }, mara)).toBe(true);
    expect(canStopTurn({ state: 'claimed', runId: null }, mara)).toBe(true);
    expect(canStopTurn({ state: 'done', runId: null }, mara)).toBe(false);
    expect(canStopTurn({ state: 'running', runId: 'run_1907' }, mara)).toBe(false);
  });
});

describe('deployments (CT-296, CT-297)', () => {
  it('fills what the deployer didn’t say with null', () => {
    const d = deployment();
    expect(d).toMatchObject({
      repo: null,
      ref: null,
      sha: null,
      url: null,
      runId: null,
      conversationId: null,
      messageId: null,
      previousId: null,
    });
    expect(Deployment.safeParse({ ...d, environment: 'x'.repeat(61) }).success).toBe(false);
    expect(Deployment.safeParse({ ...d, service: 'x'.repeat(81) }).success).toBe(false);
    expect(Deployment.safeParse({ ...d, summary: 'x'.repeat(501) }).success).toBe(false);
    expect(Deployment.safeParse({ ...d, url: 'ftp://example.com' }).success).toBe(false);
    expect(Deployment.safeParse({ ...d, sha: 'abc' }).success).toBe(false);
    expect(Deployment.safeParse({ ...d, environment: 'prod\nuction' }).success).toBe(false);
    expect(newId('deployment')).toMatch(/^dpl_/);
  });

  it('builds the board: what runs now, a newer failure, the one before', () => {
    const at = (h: number) => `2026-10-0${h < 10 ? 6 : 7}T${String(h % 10).padStart(2, '0')}:00:00.000Z`;
    const board = deployEnvironmentsFrom([
      deployment({ id: 'dpl_a1', createdAt: at(1) }),
      deployment({ id: 'dpl_a2', createdAt: at(11), service: 'API' }),
      deployment({ id: 'dpl_a3', createdAt: at(12), status: 'failed' }),
      deployment({ id: 'dpl_w1', createdAt: at(2), service: 'web', status: 'failed' }),
      deployment({ id: 'dpl_s1', createdAt: at(13), environment: 'Staging' }),
    ]);
    expect(board.environments.map((e) => e.environment)).toEqual(['Staging', 'production']);
    const prod = board.environments[1];
    expect(prod?.lastAt).toBe(at(12));
    expect(prod?.services.map((s) => [s.service, s.current?.id, s.failed?.id, s.previous?.id])).toEqual([
      ['api', 'dpl_a2', 'dpl_a3', 'dpl_a1'],
      ['web', undefined, 'dpl_w1', undefined],
    ]);
    expect(DeployEnvironmentsResponse.parse(board)).toEqual(board);
    expect(deployEnvironmentsFrom([])).toEqual({ environments: [] });
  });

  it('posts a server-made deploy card that settles into one line', () => {
    const card = DeployCard.parse({
      kind: 'deploy',
      deploymentId: 'dpl_api00000002',
      environment: 'production',
      service: 'api',
      status: 'succeeded',
      sha: SHA,
    });
    // Only the server makes a deploy card; an agent can't post one.
    expect(PostableCard.safeParse(card).success).toBe(false);
    expect(deployLine(card)).toBe('Deployed api to production · 3f9c2a');
    expect(deployLine({ ...card, status: 'failed', sha: null })).toBe('Deploy of api to production failed');
    expect(deployCardText(card)).toBe('[deploy: api to production, succeeded]');
    expect(normalizeDeployName('  web   app ')).toBe('web app');
    expect(deployGroupKey(' Production ')).toBe(deployGroupKey('production'));
    expect(linkPath('acme', { type: 'work', section: DEPLOYS_SECTION })).toBe('/acme/work/deploys');
    expect(linkPath('acme', { type: 'work', section: 'failed' })).toBe('/acme/work?section=failed');
  });

  it('gives agents record_deploy, with no key and not as a posting tool', () => {
    const t = MCP_TOOLS.record_deploy;
    expect(t.requiredKey).toBeNull();
    expect(t.readOnly).toBe(false);
    expect(MCP_POSTING_TOOLS.has('record_deploy')).toBe(false);
    const input = RecordDeployInput.parse({
      environment: ' production ',
      service: 'api',
      status: 'succeeded',
      how: 'ssh',
      summary: 'Copied the build to the VPS.',
      url: 'https://app.example.com',
    });
    expect(input.environment).toBe('production');
    expect(RecordDeployInput.safeParse({ ...input, how: 'ftp' }).success).toBe(false);
  });
});

describe('thread paging (CT-299)', () => {
  it('pages from the newest reply back', () => {
    const replies = Array.from({ length: 5 }, (_, i) => ({ id: `msg_r${i + 1}` }));
    expect(pageThreadReplies(replies, {})).toEqual({ replies, more: null });
    const newest = pageThreadReplies(replies, { limit: 2 });
    expect(newest).toEqual({ replies: [{ id: 'msg_r4' }, { id: 'msg_r5' }], more: { before: 'msg_r4' } });
    const earlier = pageThreadReplies(replies, { limit: 2, before: 'msg_r4' });
    expect(earlier).toEqual({ replies: [{ id: 'msg_r2' }, { id: 'msg_r3' }], more: { before: 'msg_r2' } });
    expect(pageThreadReplies(replies, { limit: 2, before: 'msg_r2' })).toEqual({
      replies: [{ id: 'msg_r1' }],
      more: null,
    });
    expect(pageThreadReplies(replies, { limit: 10 }).more).toBeNull();
  });
});

describe('read state across devices (CT-300)', () => {
  it('names at most so many notifications read, and only to the person', () => {
    const many = Array.from({ length: NOTIFICATION_READ_IDS_MAX + 1 }, (_, i) => `ntf_n${i}`);
    expect(RealtimeEvent.safeParse({ type: 'notification.read', ids: many }).success).toBe(false);
    expect(REALTIME_EVENT_TOPICS['notification.read']).toEqual(['me']);
  });
});

describe('runner protocol (CT-304…CT-306)', () => {
  it('takes a full head sha and a bounded list of delivered follow-ups', () => {
    const workspace = DispatchContext.shape.workspace.unwrap();
    const w = {
      repo: 'acme/app',
      branch: 'feat/x',
      baseBranch: 'main',
      defaultBranch: 'main',
      cloneUrl: 'https://github.com/acme/app.git',
    };
    expect(workspace.parse(w)).not.toHaveProperty('headSha');
    expect(workspace.parse({ ...w, headSha: SHA }).headSha).toBe(SHA);
    expect(workspace.safeParse({ ...w, headSha: 'abc1234' }).success).toBe(false);
    const tooMany = Array.from({ length: TURN_INJECT_MAX + 1 }, (_, i) => `dsp_f${i}`);
    expect(ProgressBody.safeParse({ state: 'running', injected: tooMany }).success).toBe(false);
  });
});
