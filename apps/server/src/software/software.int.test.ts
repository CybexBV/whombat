/**
 * Settings → Software development (docs/decisions/software.md) against a real Postgres and a stand-in T3 Code: the page
 * reads T3 Code's models live, the switch needs T3 Code and carries projects with it, and a saved model T3 Code can't
 * run is marked. Postgres because the switch and the setup are commits, and the stand-in because the lists are live.
 */
import { type AnyEndpoint, api, buildPath } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setProjects } from '../commands/burrows';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import { burrows, vaultNetworks } from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_GITHUB: 'fake' } });

const HOSTS: Record<string, string> = { 't3.software.test': '192.168.96.10' };
let t3: T3CodeStub;
let cookie = '';
const db = () => t.services.db;

// biome-ignore lint/suspicious/noExplicitAny: untyped answers in a test
type Json = any;

async function call(ep: AnyEndpoint, payload?: unknown): Promise<{ status: number; body: Json }> {
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, body: res.json() };
}

async function row() {
  const [r] = await db()
    .select({ software: burrows.software, projects: burrows.projects })
    .from(burrows)
    .where(eq(burrows.id, t.burrowId));
  return r;
}

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.projects = [
    {
      id: 'mcp:project-1',
      title: 'Whombat',
      workspaceRoot: '/srv/whombat',
      repositoryIdentity: { displayName: 'CybexBV/whombat' },
    },
  ];
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      const address = HOSTS[host];
      if (!address) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address, family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.96.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_software_test',
      cidr: '192.168.96.0/24',
      ports: [t3.port],
      note: 'T3',
      addedAt: t.services.clock(),
    });
  cookie = (await sessionFor(t.services, IDS.mara)).cookie;
});

afterAll(async () => {
  await t3?.close();
});

describe('software development', () => {
  it('needs T3 Code before it can be turned on', async () => {
    const page = await call(api.software.get);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ on: false, t3: 'not_connected', options: null });
    const refused = await call(api.software.setOn, { on: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.details.code).toBe('not_connected');
    expect((await row())?.software).toBe(false);
  });

  it('turns projects on with it and off with it, and projects never run without it', async () => {
    const ep = api.connections.create;
    const res = await t.api.inject({
      method: ep.method,
      url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
      headers: { cookie },
      payload: {
        catalogId: 't3code',
        signIn: 'password',
        fields: { url: `http://t3.software.test:${t3.port}` },
        login: { password: t3.pairingCode() },
        access: 'manage',
      },
    });
    expect(res.statusCode).toBe(201);

    expect(String(await t.commit(IDS.mara, setProjects, { projects: true }).catch((e) => e))).toMatch(
      /software development/i,
    );
    const on = await call(api.software.setOn, { on: true });
    expect(on.status).toBe(200);
    expect(on.body.burrow).toMatchObject({ software: true, projects: true });
    // Projects may still be switched off on their own.
    expect((await t.commit(IDS.mara, setProjects, { projects: false })).status).toBe('ok');
    expect(await row()).toEqual({ software: true, projects: false });
    expect((await t.commit(IDS.mara, setProjects, { projects: true })).status).toBe('ok');
    const off = await call(api.software.setOn, { on: false });
    expect(off.body.burrow).toMatchObject({ software: false, projects: false });
    expect((await call(api.software.setOn, { on: true })).body.burrow).toMatchObject({ projects: true });
  });

  it('reads T3 Code’s models live, keeps their names and marks one it can’t run', async () => {
    const page = await call(api.software.get);
    expect(page.body.t3).toBe('ready');
    expect(page.body.repos).toEqual(['CybexBV/whombat']);
    const codex = page.body.options.find((p: Json) => p.id === 'codex');
    expect(codex.models[0]).toMatchObject({ id: 'gpt-6.1-sol', efforts: ['low', 'high', 'xhigh'] });
    // Nothing set: every kind is Default.
    expect(page.body.setup.kinds).toEqual({});

    const saved = await call(api.software.save, {
      setup: {
        kinds: {
          backend: {
            builder: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' },
            reviewers: [
              { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' },
              { provider: 'codex', model: 'gpt-9-gone', effort: null },
            ],
            mustAgree: true,
            fallback: null,
          },
        },
        council: { seats: [], rounds: 4, target: null },
        rules: {
          pullFirst: true,
          fullAccess: true,
          finishLines: [{ repo: 'CybexBV/whombat', finishLine: 'beta' }],
        },
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.setup.kinds.backend.builder).toMatchObject({
      providerName: 'Codex',
      modelLabel: 'GPT 6.1 Sol',
    });

    const after = await call(api.software.get);
    expect(after.body.setup.council.rounds).toBe(4);
    expect(after.body.missing).toEqual([{ where: 'reviewer', kind: 'backend', index: 1 }]);
  });

  it('fills only the requested empty reviewer lists from the settings the owner saw', async () => {
    const builder = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' };
    const reviewer = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
    const before = await call(api.software.save, {
      setup: {
        kinds: {
          backend: { builder, fallback: reviewer },
          frontend: { reviewers: [builder], mustAgree: true },
          research: { builder },
        },
        council: { seats: [builder, reviewer], rounds: 2 },
        rules: { pullFirst: false, finishLines: [{ repo: 'sample/tools', finishLine: 'pr' }] },
      },
    });
    expect(before.status).toBe(200);
    const path = `/software/reviewers?burrowId=${t.burrowId}`;
    const read = async () => (await rootAnswer(t.services, 'GET', path, null)).body as Json;
    const save = (body: unknown) => rootAnswer(t.services, 'POST', path, body);
    const current = await read();
    expect(current).toMatchObject({ on: true, projects: true, kinds: before.body.setup.kinds });
    expect(current).not.toHaveProperty('rules');
    const request = {
      kinds: ['backend', 'frontend', 'contract'],
      reviewer,
      expectedSetupHash: current.setupHash,
    };
    expect((await save({ ...request, builder })).status).toBe(400);
    expect((await save({ ...request, reviewer: { ...reviewer, effort: 'invalid' } })).status).toBe(409);
    expect(await save(request)).toEqual({ status: 200, body: { changed: ['backend', 'contract'] } });
    expect((await save({ ...request, kinds: ['design'] })).status).toBe(409);
    const after = await read();
    expect(after.kinds.backend.reviewers).toMatchObject([reviewer]);
    const setup = (await call(api.software.get)).body.setup;
    const prior = before.body.setup;
    expect(setup).toEqual({
      ...prior,
      updatedAt: expect.any(String),
      kinds: {
        ...prior.kinds,
        backend: { ...prior.kinds.backend, reviewers: after.kinds.backend.reviewers },
        contract: {
          builder: null,
          reviewers: after.kinds.backend.reviewers,
          mustAgree: false,
          fallback: null,
        },
      },
    });
    expect(await save({ ...request, expectedSetupHash: after.setupHash })).toEqual({
      status: 200,
      body: { changed: [] },
    });
    expect(await read()).toEqual(after);
  });

  it('refuses a model that reviews one kind twice', async () => {
    const twice = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high' };
    const res = await call(api.software.save, {
      setup: { kinds: { design: { reviewers: [twice, twice] } } },
    });
    expect(res.status).toBe(400);
  });
});
