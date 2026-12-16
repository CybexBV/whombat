/**
 * T3 Code's look at a project's parts for `/code` (docs/decisions/prompts.md), against a T3 Code stand-in: choosing a
 * project starts one look in its checkout on a quick model, its answer is read and kept, and its thread is settled; a
 * look that finds nothing keeps the list from before; the AI menus list what T3 Code runs, and the project picker reads
 * the same project list as a launch. Needs Postgres: the claim and the list go through the commit pipeline, and the apps
 * read them back from the route.
 */
import { api, buildPath } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startT3Code, type T3CodeStub } from '../connections/testing/t3code-stub';
import { codeProjectSettles, vaultNetworks } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { resolveProjectTitle } from '../t3code/live';
import { managedT3Connection } from '../t3code/providers';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { forgetConnectionReads } from '../things/kinds/read';
import { useVaultNetForTests } from '../vault/net';
import { promptProjects } from './routes';

const t = useTestServer({ seed: true, listen: true });
const HOST = 't3.parts.test';
const PROJECT = 'mcp:project-1';

let t3: T3CodeStub;
let cookie = '';

// biome-ignore lint/suspicious/noExplicitAny: untyped JSON answers in a test
type Json = Record<string, any>;

async function call(op: 'parts' | 'lookAtParts', again = false): Promise<Json> {
  const ep = api.prompts[op];
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}${op === 'parts' ? `?projectId=${PROJECT}` : ''}`,
    headers: { cookie },
    ...(op === 'lookAtParts' ? { payload: { projectId: PROJECT, ...(again ? { again } : {}) } } : {}),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Json;
}

const launches = () => t3.calls.filter((c) => c.name === 't3_thread_launch');
const settled = (threadId: string) =>
  t3.calls.some(
    (c) => c.name === 't3_thread_organize' && c.args.threadId === threadId && c.args.action === 'settle',
  );

beforeAll(async () => {
  t3 = await startT3Code();
  t3.knobs.holdsWaits = true;
  t3.knobs.projects = [{ id: PROJECT, title: 'Fusebox', workspaceRoot: '/srv/fusebox' }];
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      if (host !== HOST)
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address: '192.168.96.10', family: 4 }];
    },
    dialAddress: () => '127.0.0.1',
    deadlineMs: 5000,
  });
  await t.services.db.insert(vaultNetworks).values({
    id: 'vnw_parts_test',
    cidr: '192.168.96.0/24',
    ports: [t3.port],
    note: 'T3',
    addedAt: t.services.clock(),
  });
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://${HOST}:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode, res.body).toBe(201);
});

afterAll(async () => {
  await t3?.close();
});

describe('the AI menus of `/code` and a prompt', () => {
  it('list what T3 Code runs now, with each model’s fast tier', async () => {
    const ep = api.delegations.models;
    const res = await t.api.inject({
      method: ep.method,
      url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
      headers: { cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ t3: 'ready' });
    expect(res.json().options[0].models[0]).toMatchObject({ id: 'gpt-6.1-sol', fast: true });
  });

  it('share T3 Code’s project list with a launch’s project name, in either order', async () => {
    const conn = await managedT3Connection(t.services.db, t.burrowId);
    if (!conn) throw new Error('no connection');
    for (const liveFirst of [true, false]) {
      forgetConnectionReads(t.services, conn.id);
      const live = () => resolveProjectTitle(t.services, conn, PROJECT);
      if (liveFirst) expect(await live()).toBe('Fusebox');
      expect((await promptProjects(t.services, t.burrowId)).t3).toBe('ready');
      expect(await live()).toBe('Fusebox');
    }
  });
});

describe('a look at a project’s parts', () => {
  const found = [
    { name: 'Billing', about: 'Plans and invoices.', paths: ['src/billing'] },
    { name: 'Web app', about: 'The screens.', paths: ['web'] },
  ];

  it('starts once in the project’s checkout, keeps what it found and settles its thread', async () => {
    expect(await call('lookAtParts')).toMatchObject({ parts: null, looking: true, t3: 'ready' });
    await vi.waitFor(() => expect(launches()).toHaveLength(1));
    const [launch] = launches();
    expect(launch?.args).toMatchObject({ projectId: PROJECT, runtimeMode: 'full-access' });
    expect(launch?.args.workspaceStrategy).toBeUndefined();
    // A look under way isn't started twice.
    expect(await call('lookAtParts', true)).toMatchObject({ looking: true });
    expect(launches()).toHaveLength(1);

    const threadId = [...t3.threads.keys()][0] as string;
    t3.finish(threadId, `Found these:\n${JSON.stringify({ parts: found })}`);
    await vi.waitFor(
      async () => expect(await call('parts')).toMatchObject({ parts: found, looking: false }),
      {
        timeout: 10_000,
      },
    );
    expect(settled(threadId)).toBe(true);
    expect(
      await t.services.db.select().from(codeProjectSettles).where(eq(codeProjectSettles.threadId, threadId)),
    ).toEqual([expect.objectContaining({ source: 'parts', mode: 'settled', origin: 'whombat' })]);
    // A fresh list is shown as it is.
    expect(await call('lookAtParts')).toMatchObject({ parts: found, looking: false });
    expect(launches()).toHaveLength(1);
  });

  it('keeps the list from before when Look again finds nothing', async () => {
    expect(await call('lookAtParts', true)).toMatchObject({ parts: found, looking: true });
    await vi.waitFor(() => expect(launches()).toHaveLength(2));
    const threadId = [...t3.threads.keys()][1] as string;
    t3.finish(threadId, 'I couldn’t tell what the parts are.');
    await vi.waitFor(
      async () => expect(await call('parts')).toMatchObject({ looking: false, failed: true }),
      {
        timeout: 10_000,
      },
    );
    expect((await call('parts')).parts).toEqual(found);
    expect(settled(threadId)).toBe(true);
  });
});
